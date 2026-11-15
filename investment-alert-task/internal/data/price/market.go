package price

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

// PriceData is one price observation for a rule symbol.
type PriceData struct {
	Symbol    string
	Price     float64
	Timestamp time.Time
}

// Validate checks if the price data is valid
func (p *PriceData) Validate() error {
	if p.Price <= 0 {
		return fmt.Errorf("invalid price: %f", p.Price)
	}
	if p.Symbol == "" {
		return fmt.Errorf("symbol cannot be empty")
	}
	return nil
}

// Request asks for the price of one rule symbol. AssetType is "CRYPTO" or "STOCK".
type Request struct {
	Symbol    string
	AssetType string
}

// MarketClient fetches prices from the same free sources finance-inner uses
// (MarketPriceServiceImpl), tuned to call them as rarely as possible:
//
//	CRYPTO              → CoinGecko /coins/markets (ONE batched call for all symbols)
//	STOCK, US (no ".")  → Finnhub /quote when FINNHUB_API_KEY is set, else Yahoo
//	STOCK, .HK/.SS/.SZ/.T/.PA/... → Yahoo v8/finance/chart (needs a browser User-Agent)
//
// Pyth Hermes is no longer used: its public /v2/updates/price/latest returns 401 without a key.
//
// Rate-limit strategy (alerts tolerate a few minutes of price delay):
//   - per-symbol cache: a price younger than cacheTTL is reused, no HTTP call at all
//   - per-provider cooldown: a 401/403/429 parks that provider, doubling from
//     minCooldown up to maxCooldown, reset on the next success; stale cached prices
//     are NOT evaluated while a provider is down (avoids alerting on old data)
//   - per-symbol providers (Finnhub/Yahoo) are called sequentially with a small gap,
//     never as a burst of parallel goroutines
//   - Finnhub failure/cooldown falls back to Yahoo for US tickers
type MarketClient struct {
	http          *http.Client
	finnhubKey    string
	coingeckoKey  string
	cacheTTL      time.Duration
	requestGap    time.Duration
	coingeckoBase string
	finnhubBase   string
	yahooBase     string

	mu        sync.Mutex
	cache     map[string]cachedPrice // key: assetType|normalizedSymbol
	cooldowns map[string]*cooldown   // key: provider name
	now       func() time.Time
}

type cachedPrice struct {
	price     float64
	fetchedAt time.Time
}

type cooldown struct {
	until time.Time
	wait  time.Duration
}

const (
	providerCoinGecko = "coingecko"
	providerFinnhub   = "finnhub"
	providerYahoo     = "yahoo"

	minCooldown = 5 * time.Minute
	maxCooldown = time.Hour

	yahooUserAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
		"(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
)

// errRateLimited marks a response that should put the provider into cooldown.
type errRateLimited struct{ status int }

func (e errRateLimited) Error() string {
	return fmt.Sprintf("rate limited / unauthorized (HTTP %d)", e.status)
}

// NewMarketClient builds a client. cacheTTL is how long a fetched price is reused.
func NewMarketClient(finnhubKey, coingeckoKey string, cacheTTL time.Duration) *MarketClient {
	return &MarketClient{
		http:          &http.Client{Timeout: 15 * time.Second},
		finnhubKey:    finnhubKey,
		coingeckoKey:  coingeckoKey,
		cacheTTL:      cacheTTL,
		requestGap:    300 * time.Millisecond,
		coingeckoBase: "https://api.coingecko.com",
		finnhubBase:   "https://finnhub.io",
		yahooBase:     "https://query1.finance.yahoo.com",
		cache:         make(map[string]cachedPrice),
		cooldowns:     make(map[string]*cooldown),
		now:           time.Now,
	}
}

// GetPrices returns fresh (≤ cacheTTL old) prices keyed by the rule's original Symbol.
// Symbols that can't be priced right now are simply absent from the result.
func (c *MarketClient) GetPrices(ctx context.Context, reqs []Request) map[string]*PriceData {
	out := make(map[string]*PriceData)

	// Deduplicate, and split into "already cached" vs "needs fetch" per route.
	var cryptoMiss []string            // normalized crypto symbols to fetch
	stockMiss := make(map[string]bool) // normalized stock symbols to fetch
	type target struct{ key, symbol string }
	targets := make([]target, 0, len(reqs))
	seen := make(map[string]bool)

	for _, r := range reqs {
		isCrypto := !strings.EqualFold(r.AssetType, "STOCK")
		norm := NormalizeStockSymbol(r.Symbol)
		if isCrypto {
			norm = NormalizeCryptoSymbol(r.Symbol)
		}
		if norm == "" {
			continue
		}
		key := cacheKey(isCrypto, norm)
		targets = append(targets, target{key, r.Symbol})
		if seen[key] || c.isFresh(key) {
			seen[key] = true
			continue
		}
		seen[key] = true
		if isCrypto {
			cryptoMiss = append(cryptoMiss, norm)
		} else {
			stockMiss[norm] = true
		}
	}

	if len(cryptoMiss) > 0 {
		c.fetchCrypto(ctx, cryptoMiss)
	}
	first := true
	for sym := range stockMiss {
		if ctx.Err() != nil {
			break
		}
		if !first && !sleepCtx(ctx, c.requestGap) {
			break
		}
		first = false
		c.fetchStock(ctx, sym)
	}

	c.mu.Lock()
	defer c.mu.Unlock()
	for _, t := range targets {
		cp, ok := c.cache[t.key]
		if !ok || c.now().Sub(cp.fetchedAt) > c.cacheTTL {
			continue // never evaluate stale data
		}
		out[t.symbol] = &PriceData{Symbol: t.symbol, Price: cp.price, Timestamp: cp.fetchedAt}
	}
	return out
}

func cacheKey(isCrypto bool, norm string) string {
	if isCrypto {
		return "CRYPTO|" + norm
	}
	return "STOCK|" + norm
}

func (c *MarketClient) isFresh(key string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	cp, ok := c.cache[key]
	return ok && c.now().Sub(cp.fetchedAt) < c.cacheTTL
}

func (c *MarketClient) store(key string, p float64) {
	c.mu.Lock()
	c.cache[key] = cachedPrice{price: p, fetchedAt: c.now()}
	c.mu.Unlock()
}

// ── Cooldown bookkeeping ──────────────────────────────────────────────────────

func (c *MarketClient) available(provider string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	cd, ok := c.cooldowns[provider]
	return !ok || !c.now().Before(cd.until)
}

func (c *MarketClient) recordResult(provider string, err error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if err == nil {
		delete(c.cooldowns, provider)
		return
	}
	if _, ok := err.(errRateLimited); !ok {
		return // transient/unknown-symbol errors don't park the whole provider
	}
	cd, ok := c.cooldowns[provider]
	if !ok {
		cd = &cooldown{wait: minCooldown}
		c.cooldowns[provider] = cd
	} else if c.now().Before(cd.until) {
		return // already parked (another symbol hit the same wall)
	} else {
		cd.wait *= 2
		if cd.wait > maxCooldown {
			cd.wait = maxCooldown
		}
	}
	cd.until = c.now().Add(cd.wait)
	log.Printf("⏸️  %s %v — pausing it for %s", provider, err, cd.wait)
}

// ── Crypto: CoinGecko (single batched call) ──────────────────────────────────

func (c *MarketClient) fetchCrypto(ctx context.Context, symbols []string) {
	if !c.available(providerCoinGecko) {
		return
	}
	lower := make([]string, len(symbols))
	for i, s := range symbols {
		lower[i] = strings.ToLower(s)
	}
	u := c.coingeckoBase + "/api/v3/coins/markets?vs_currency=usd&per_page=250&symbols=" +
		url.QueryEscape(strings.Join(lower, ","))
	headers := map[string]string{}
	if c.coingeckoKey != "" {
		headers["x-cg-demo-api-key"] = c.coingeckoKey
	}
	body, err := c.get(ctx, u, headers)
	c.recordResult(providerCoinGecko, err)
	if err != nil {
		log.Printf("⚠️  CoinGecko fetch failed: %v", err)
		return
	}
	var coins []struct {
		Symbol       string  `json:"symbol"`
		CurrentPrice float64 `json:"current_price"`
	}
	if err := json.Unmarshal(body, &coins); err != nil {
		log.Printf("⚠️  CoinGecko parse failed: %v", err)
		return
	}
	// Results are market-cap ordered; a ticker can be shared by several coins — keep the first.
	got := make(map[string]bool)
	for _, coin := range coins {
		sym := strings.ToUpper(coin.Symbol)
		if sym == "" || got[sym] || coin.CurrentPrice <= 0 {
			continue
		}
		got[sym] = true
		c.store(cacheKey(true, sym), coin.CurrentPrice)
	}
}

// ── Stocks: Finnhub (US) / Yahoo (everything else, and US fallback) ──────────

func (c *MarketClient) fetchStock(ctx context.Context, sym string) {
	key := cacheKey(false, sym)
	if !strings.Contains(sym, ".") && c.finnhubKey != "" && c.available(providerFinnhub) {
		p, err := c.finnhubQuote(ctx, sym)
		c.recordResult(providerFinnhub, err)
		if err == nil {
			c.store(key, p)
			return
		}
		log.Printf("⚠️  Finnhub %s failed (%v), falling back to Yahoo", sym, err)
	}
	if !c.available(providerYahoo) {
		return
	}
	p, err := c.yahooChart(ctx, sym)
	c.recordResult(providerYahoo, err)
	if err != nil {
		log.Printf("⚠️  Yahoo %s failed: %v", sym, err)
		return
	}
	c.store(key, p)
}

func (c *MarketClient) finnhubQuote(ctx context.Context, sym string) (float64, error) {
	u := c.finnhubBase + "/api/v1/quote?symbol=" + url.QueryEscape(sym) + "&token=" + url.QueryEscape(c.finnhubKey)
	body, err := c.get(ctx, u, nil)
	if err != nil {
		return 0, err
	}
	var q struct {
		C float64 `json:"c"`
	}
	if err := json.Unmarshal(body, &q); err != nil {
		return 0, err
	}
	if q.C <= 0 {
		return 0, fmt.Errorf("no quote for %s", sym)
	}
	return q.C, nil
}

func (c *MarketClient) yahooChart(ctx context.Context, sym string) (float64, error) {
	u := c.yahooBase + "/v8/finance/chart/" + url.PathEscape(sym) + "?range=1d&interval=1d"
	body, err := c.get(ctx, u, map[string]string{"User-Agent": yahooUserAgent})
	if err != nil {
		return 0, err
	}
	var r struct {
		Chart struct {
			Result []struct {
				Meta struct {
					RegularMarketPrice float64 `json:"regularMarketPrice"`
				} `json:"meta"`
			} `json:"result"`
		} `json:"chart"`
	}
	if err := json.Unmarshal(body, &r); err != nil {
		return 0, err
	}
	if len(r.Chart.Result) == 0 || r.Chart.Result[0].Meta.RegularMarketPrice <= 0 {
		return 0, fmt.Errorf("no quote for %s", sym)
	}
	return r.Chart.Result[0].Meta.RegularMarketPrice, nil
}

func (c *MarketClient) get(ctx context.Context, u string, headers map[string]string) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return nil, err
	}
	switch {
	case resp.StatusCode == http.StatusUnauthorized, resp.StatusCode == http.StatusForbidden,
		resp.StatusCode == http.StatusTooManyRequests:
		return nil, errRateLimited{resp.StatusCode}
	case resp.StatusCode != http.StatusOK:
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	return body, nil
}

func sleepCtx(ctx context.Context, d time.Duration) bool {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-t.C:
		return true
	}
}

// ── Symbol normalization ─────────────────────────────────────────────────────
// Rules may hold plain symbols ("BTC", "AAPL", "0700.HK") or legacy Pyth-style
// ones ("BTC/USD", "Crypto.BTC/USD", "Equity.US.QQQ/USD").

// NormalizeCryptoSymbol turns "Crypto.BTC/USD", "BTC/USD", "btc-usd", "BTC" into "BTC".
func NormalizeCryptoSymbol(s string) string {
	s = strings.ToUpper(strings.TrimSpace(s))
	s = strings.TrimPrefix(s, "CRYPTO.")
	if i := strings.IndexAny(s, "/-"); i > 0 {
		s = s[:i]
	}
	return s
}

// NormalizeStockSymbol turns legacy Pyth equity names into Yahoo/Finnhub tickers:
// "Equity.US.QQQ/USD" → "QQQ", "Equity.HK.700/HKD" → "0700.HK",
// "Equity.CN.600519/CNY" → "600519.SS", "Equity.JP.7203/JPY" → "7203.T".
// Plain tickers ("AAPL", "MC.PA") pass through upper-cased.
func NormalizeStockSymbol(s string) string {
	s = strings.ToUpper(strings.TrimSpace(s))
	if !strings.HasPrefix(s, "EQUITY.") {
		return s
	}
	rest := strings.TrimPrefix(s, "EQUITY.")
	parts := strings.SplitN(rest, ".", 2)
	if len(parts) != 2 {
		return ""
	}
	market, code := parts[0], parts[1]
	if i := strings.Index(code, "/"); i > 0 {
		code = code[:i]
	}
	switch market {
	case "US":
		return code
	case "HK":
		for len(code) < 4 {
			code = "0" + code
		}
		return code + ".HK"
	case "CN":
		if strings.HasPrefix(code, "6") {
			return code + ".SS"
		}
		return code + ".SZ"
	case "JP":
		return code + ".T"
	default:
		return code
	}
}
