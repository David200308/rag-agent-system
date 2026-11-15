package price

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

type fakeUpstream struct {
	srv                       *httptest.Server
	coingecko, finnhub, yahoo atomic.Int32
	yahooStatus               atomic.Int32
	lastYahooUA               atomic.Value
}

func newFakeUpstream(t *testing.T) *fakeUpstream {
	f := &fakeUpstream{}
	f.yahooStatus.Store(200)
	f.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasPrefix(r.URL.Path, "/api/v3/coins/markets"):
			f.coingecko.Add(1)
			// Two coins share "btc"; the first (highest market cap) must win.
			w.Write([]byte(`[{"symbol":"btc","current_price":64000},{"symbol":"eth","current_price":1800},{"symbol":"btc","current_price":1}]`))
		case r.URL.Path == "/api/v1/quote":
			f.finnhub.Add(1)
			w.Write([]byte(`{"c":356.27}`))
		case strings.HasPrefix(r.URL.Path, "/v8/finance/chart/"):
			f.yahoo.Add(1)
			f.lastYahooUA.Store(r.Header.Get("User-Agent"))
			if s := int(f.yahooStatus.Load()); s != 200 {
				w.WriteHeader(s)
				return
			}
			w.Write([]byte(`{"chart":{"result":[{"meta":{"regularMarketPrice":386.6}}]}}`))
		default:
			w.WriteHeader(404)
		}
	}))
	t.Cleanup(f.srv.Close)
	return f
}

func newTestClient(f *fakeUpstream, finnhubKey string, clock *time.Time) *MarketClient {
	c := NewMarketClient(finnhubKey, "", 4*time.Minute)
	c.coingeckoBase, c.finnhubBase, c.yahooBase = f.srv.URL, f.srv.URL, f.srv.URL
	c.requestGap = 0
	c.now = func() time.Time { return *clock }
	return c
}

func TestGetPrices_RoutesAndBatches(t *testing.T) {
	f := newFakeUpstream(t)
	now := time.Now()
	c := newTestClient(f, "key", &now)

	got := c.GetPrices(context.Background(), []Request{
		{Symbol: "BTC/USD", AssetType: "CRYPTO"},
		{Symbol: "ETH", AssetType: "CRYPTO"},
		{Symbol: "AAPL", AssetType: "STOCK"},
		{Symbol: "0700.HK", AssetType: "STOCK"},
	})

	if f.coingecko.Load() != 1 {
		t.Fatalf("crypto should be one batched CoinGecko call, got %d", f.coingecko.Load())
	}
	if f.finnhub.Load() != 1 || f.yahoo.Load() != 1 {
		t.Fatalf("want US→Finnhub and .HK→Yahoo once each, got finnhub=%d yahoo=%d", f.finnhub.Load(), f.yahoo.Load())
	}
	if ua, _ := f.lastYahooUA.Load().(string); !strings.HasPrefix(ua, "Mozilla/") {
		t.Fatalf("Yahoo needs a browser User-Agent, got %q", ua)
	}
	want := map[string]float64{"BTC/USD": 64000, "ETH": 1800, "AAPL": 356.27, "0700.HK": 386.6}
	for sym, p := range want {
		if got[sym] == nil || got[sym].Price != p {
			t.Errorf("%s: want %v, got %+v", sym, p, got[sym])
		}
		if got[sym] != nil && got[sym].Symbol != sym {
			t.Errorf("result must be keyed by the rule's original symbol, got %q", got[sym].Symbol)
		}
	}
}

func TestGetPrices_CacheSkipsCallsUntilTTL(t *testing.T) {
	f := newFakeUpstream(t)
	now := time.Now()
	c := newTestClient(f, "", &now)
	reqs := []Request{{Symbol: "BTC", AssetType: "CRYPTO"}, {Symbol: "AAPL", AssetType: "STOCK"}}

	c.GetPrices(context.Background(), reqs)
	now = now.Add(3 * time.Minute)
	if got := c.GetPrices(context.Background(), reqs); len(got) != 2 {
		t.Fatalf("cached prices should still be returned, got %d", len(got))
	}
	if f.coingecko.Load() != 1 || f.yahoo.Load() != 1 {
		t.Fatalf("within TTL there must be no new calls, got coingecko=%d yahoo=%d", f.coingecko.Load(), f.yahoo.Load())
	}
	now = now.Add(2 * time.Minute) // past the 4m TTL
	c.GetPrices(context.Background(), reqs)
	if f.coingecko.Load() != 2 || f.yahoo.Load() != 2 {
		t.Fatalf("after TTL prices must be refetched, got coingecko=%d yahoo=%d", f.coingecko.Load(), f.yahoo.Load())
	}
	if f.finnhub.Load() != 0 {
		t.Fatal("without a Finnhub key, US stocks must go to Yahoo")
	}
}

func TestGetPrices_CooldownOn401AndNoStaleData(t *testing.T) {
	f := newFakeUpstream(t)
	now := time.Now()
	c := newTestClient(f, "", &now)
	reqs := []Request{{Symbol: "MC.PA", AssetType: "STOCK"}, {Symbol: "7203.T", AssetType: "STOCK"}}

	f.yahooStatus.Store(401)
	if got := c.GetPrices(context.Background(), reqs); len(got) != 0 {
		t.Fatalf("no prices expected on 401, got %v", got)
	}
	if f.yahoo.Load() != 1 {
		t.Fatalf("after the first 401 the provider must be parked, got %d calls", f.yahoo.Load())
	}

	now = now.Add(4 * time.Minute) // still inside the 5m cooldown
	c.GetPrices(context.Background(), reqs)
	if f.yahoo.Load() != 1 {
		t.Fatalf("no calls during cooldown, got %d", f.yahoo.Load())
	}

	now = now.Add(2 * time.Minute) // cooldown over, still failing → doubles to 10m
	c.GetPrices(context.Background(), reqs)
	calls := f.yahoo.Load()
	now = now.Add(9 * time.Minute)
	c.GetPrices(context.Background(), reqs)
	if f.yahoo.Load() != calls {
		t.Fatal("second cooldown should be 10m (exponential backoff)")
	}

	f.yahooStatus.Store(200)
	now = now.Add(2 * time.Minute)
	if got := c.GetPrices(context.Background(), reqs); len(got) != 2 {
		t.Fatalf("provider should recover after cooldown, got %v", got)
	}
}

func TestNormalizeSymbols(t *testing.T) {
	crypto := map[string]string{"BTC": "BTC", "btc/usd": "BTC", "Crypto.ETH/USD": "ETH", "SOL-USD": "SOL"}
	for in, want := range crypto {
		if got := NormalizeCryptoSymbol(in); got != want {
			t.Errorf("crypto %q: want %q, got %q", in, want, got)
		}
	}
	stock := map[string]string{
		"aapl": "AAPL", "MC.PA": "MC.PA", "Equity.US.QQQ/USD": "QQQ",
		"Equity.HK.700/HKD": "0700.HK", "Equity.CN.600519/CNY": "600519.SS",
		"Equity.CN.000001/CNY": "000001.SZ", "Equity.JP.7203/JPY": "7203.T",
	}
	for in, want := range stock {
		if got := NormalizeStockSymbol(in); got != want {
			t.Errorf("stock %q: want %q, got %q", in, want, got)
		}
	}
}
