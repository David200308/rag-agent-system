package tui

import (
	"fmt"
	"net/url"
	"strconv"
	"strings"

	tea "github.com/charmbracelet/bubbletea"
)

var currencies = []string{"HKD", "USD", "CNY", "JPY", "SGD", "GBP", "AUD", "EUR", "CAD"}

// finResource describes one financial collection: how to list it and which fields its form has.
type finResource struct {
	key, title, path, empty string
	cols                    []Column
	cells                   func(m map[string]any) []string
	fields                  func() []Field
	// prepare adjusts the form values before sending (e.g. computed totals).
	prepare func(vals map[string]any, ctx *Ctx) error
	// editable reports whether a row can be edited (auto-tracked rows can't).
	editable func(m map[string]any) bool
	// deleteID / deletePrompt let a row delete something other than itself.
	deleteID     func(m map[string]any) string
	deletePrompt func(m map[string]any) string
	label        func(m map[string]any) string
}

func finResources() []finResource {
	return []finResource{
		{
			key: "deposits", title: "Deposits", path: "/api/v1/financial/deposits", empty: "No deposits yet. Press n to add one.",
			cols: []Column{{"PLATFORM", 0}, {"TYPE", 6}, {"AMOUNT", 18}, {"CONVERTED", 18}},
			cells: func(m map[string]any) []string {
				return []string{stBold.Render(str(m, "platform")), str(m, "depositType"),
					num(m["amount"]) + " " + str(m, "currency"), num(m["convertedAmount"]) + " " + str(m, "convertedCurrency")}
			},
			fields: func() []Field {
				return []Field{
					{Key: "platform", Label: "Platform", Required: true, Placeholder: "e.g. HSBC"},
					{Key: "platformType", Label: "Platform type", Placeholder: "e.g. Bank"},
					{Key: "countryRegion", Label: "Country/region", Placeholder: "e.g. HK"},
					{Key: "depositType", Label: "Deposit type", Kind: Select, Options: []string{"FLEX", "FIXED"}},
					{Key: "currency", Label: "Currency", Kind: Select, Options: currencies},
					{Key: "amount", Label: "Amount", Kind: Number, Required: true},
				}
			},
			label: func(m map[string]any) string { return str(m, "platform") },
		},
		{
			key: "stocks", title: "Stocks", path: "/api/v1/financial/stocks", empty: "No stocks yet. Press n to add one.",
			cols: []Column{{"SYMBOL", 10}, {"NAME", 0}, {"SHARES", 10}, {"PRICE", 16}, {"PNL", 9}},
			cells: func(m map[string]any) []string {
				price := stDim.Render("—")
				if v, ok := m["currentPrice"].(float64); ok {
					price = fmt.Sprintf("%.2f %s", v, str(m, "priceCurrency"))
				}
				return []string{stBold.Render(str(m, "symbol")), str(m, "name"), num(m["stockAmount"]), price, pnl(m["pnlPercent"])}
			},
			fields: func() []Field {
				return []Field{
					{Key: "stockType", Label: "Market", Kind: Select, Options: []string{"US_STOCK", "HK_STOCK", "CN_STOCK", "JP_STOCK", "FR_STOCK"}},
					{Key: "symbol", Label: "Symbol", Required: true, Placeholder: "e.g. AAPL, 0700.HK"},
					{Key: "name", Label: "Name", Placeholder: "leave empty to look it up"},
					{Key: "broker", Label: "Broker"},
					{Key: "stockAmount", Label: "Shares", Kind: Number, Required: true},
					{Key: "investAmount", Label: "Amount invested", Kind: Number, Required: true},
					{Key: "currency", Label: "Currency", Kind: Select, Options: currencies},
					{Key: "fee", Label: "Fee", Kind: Number},
				}
			},
			prepare: func(vals map[string]any, ctx *Ctx) error {
				if name, _ := vals["name"].(string); name == "" {
					sym, _ := vals["symbol"].(string)
					var res map[string]any
					if ctx.C.JSON("GET", "/api/v1/financial/stocks/lookup?symbol="+url.QueryEscape(sym), nil, &res) == nil {
						if n := str(res, "name"); n != "" {
							vals["name"] = n
						}
					}
				}
				return nil
			},
			label: func(m map[string]any) string { return str(m, "symbol") },
		},
		{
			key: "crypto", title: "Crypto", path: "/api/v1/financial/crypto", empty: "No crypto yet. Press n to add one.",
			cols: []Column{{"SYMBOL", 10}, {"NAME", 0}, {"AMOUNT", 14}, {"PRICE (USDT)", 14}, {"PNL", 9}},
			cells: func(m map[string]any) []string {
				return []string{stBold.Render(str(m, "symbol")), str(m, "name"), num(m["amount"]), num(m["currentPrice"]), pnl(m["pnlPercent"])}
			},
			fields: func() []Field {
				return []Field{
					{Key: "symbol", Label: "Symbol", Required: true, Placeholder: "e.g. BTC"},
					{Key: "name", Label: "Name", Placeholder: "e.g. Bitcoin"},
					{Key: "amount", Label: "Amount", Kind: Number, Required: true},
					{Key: "investAmount", Label: "Amount invested", Kind: Number, Required: true},
					{Key: "currency", Label: "Currency", Kind: Select, Options: currencies},
				}
			},
			label: func(m map[string]any) string { return str(m, "symbol") },
		},
		{
			key: "futures", title: "Futures", path: "/api/v1/financial/futures", empty: "No futures yet. Press n to add a position or track a DEX wallet.",
			cols: []Column{{"VENUE", 0}, {"SYMBOL", 12}, {"SIDE", 5}, {"QTY", 10}, {"LEV", 5}, {"ENTRY", 10}, {"MARK", 10}, {"LIQ", 10}, {"PNL", 9}},
			cells: func(m map[string]any) []string {
				venue := str(m, "exchange")
				if str(m, "source") != "MANUAL" {
					venue += stGreen.Render(" auto")
				}
				side := str(m, "side")
				if side == "LONG" {
					side = stGreen.Render(side)
				} else if side == "SHORT" {
					side = stRed.Render(side)
				}
				sym := str(m, "symbol")
				if sym == "" {
					sym = stDim.Render(shortAddr(str(m, "connectionAddress")))
				}
				lev := "—"
				if m["leverage"] != nil {
					lev = num(m["leverage"]) + "x"
				}
				return []string{venue, stBold.Render(sym), orDash(side), num(m["quantity"]), lev,
					num(m["entryPrice"]), num(m["currentPrice"]), num(m["liquidationPrice"]), pnl(m["pnlPercent"])}
			},
			fields: func() []Field {
				isDex := func(v map[string]string) bool { return strings.HasPrefix(v["venue"], "CRYPTO_DEX") }
				notDex := func(v map[string]string) bool { return !isDex(v) }
				return []Field{
					{Key: "venue", Label: "Venue", Kind: Select, Options: []string{
						"CRYPTO_CEX · BINANCE", "CRYPTO_CEX · OKX", "CRYPTO_CEX · KRAKEN", "SECURITY · IBKR",
						"CRYPTO_DEX · HYPERLIQUID", "CRYPTO_DEX · JUPITER_PERPS", "CRYPTO_DEX · LIGHTER"}},
					{Key: "connectionAddress", Label: "Wallet address", Required: true, Placeholder: "positions are tracked automatically", Show: isDex},
					{Key: "symbol", Label: "Symbol", Required: true, Placeholder: "e.g. BTCUSDT", Show: notDex},
					{Key: "side", Label: "Side", Kind: Select, Options: []string{"LONG", "SHORT"}, Show: notDex},
					{Key: "quantity", Label: "Quantity", Kind: Number, Required: true, Show: notDex},
					{Key: "entryPrice", Label: "Entry price", Kind: Number, Required: true, Show: notDex},
					{Key: "leverage", Label: "Leverage", Kind: Number, Show: notDex},
					{Key: "currency", Label: "Currency", Kind: Select, Options: append([]string{"USDT", "USDC"}, currencies...), Show: notDex},
				}
			},
			prepare: func(vals map[string]any, _ *Ctx) error {
				venue, _ := vals["venue"].(string)
				delete(vals, "venue")
				if kind, exch, ok := strings.Cut(venue, " · "); ok {
					vals["exchangeKind"], vals["exchange"] = kind, exch
				}
				return nil
			},
			editable: func(m map[string]any) bool { return str(m, "source") == "MANUAL" },
			deleteID: func(m map[string]any) string {
				if str(m, "source") != "MANUAL" && str(m, "sourceConnectionId") != "" {
					return str(m, "sourceConnectionId")
				}
				return str(m, "id")
			},
			deletePrompt: func(m map[string]any) string {
				if str(m, "source") != "MANUAL" {
					return fmt.Sprintf("Stop tracking %s wallet %s?\nAll positions from that wallet disappear from the list.",
						str(m, "exchange"), shortAddr(str(m, "connectionAddress")))
				}
				return fmt.Sprintf("Delete %s %s position?", str(m, "symbol"), str(m, "side"))
			},
			label: func(m map[string]any) string { return str(m, "symbol") },
		},
		{
			key: "cards", title: "Cards", path: "/api/v1/financial/cards", empty: "No cards yet. Press n to add one.",
			cols: []Column{{"BANK", 0}, {"CARD", 0}, {"NETWORK", 10}, {"EXPIRY", 8}, {"LIMIT", 16}},
			cells: func(m map[string]any) []string {
				limit := stDim.Render("—")
				if m["creditLimit"] != nil {
					limit = num(m["creditLimit"]) + " " + str(m, "creditLimitCurrency")
				}
				return []string{str(m, "bank"), stBold.Render(str(m, "cardName")), str(m, "network"), str(m, "expireDate"), limit}
			},
			fields: func() []Field {
				return []Field{
					{Key: "bank", Label: "Bank", Required: true},
					{Key: "cardName", Label: "Card name", Required: true},
					{Key: "network", Label: "Network", Kind: Select, Options: []string{"Visa", "Mastercard", "UnionPay", "JCB", "AMEX"}},
					{Key: "types", Label: "Types", Kind: List, Placeholder: "Credit, Debit, ATM"},
					{Key: "countryRegion", Label: "Country/region"},
					{Key: "expireDate", Label: "Expiry", Placeholder: "YYYY-MM"},
					{Key: "creditLimit", Label: "Credit limit", Kind: Number},
					{Key: "creditLimitCurrency", Label: "Limit currency", Kind: Select, Options: currencies},
				}
			},
			label: func(m map[string]any) string { return str(m, "cardName") },
		},
		{
			key: "salary", title: "Salary", path: "/api/v1/financial/salary", empty: "No salary records yet. Press n to add one.",
			cols: []Column{{"PERIOD", 8}, {"REGION", 0}, {"SALARY", 14}, {"BONUS", 12}, {"TAX", 12}, {"EXPENSES", 14}},
			cells: func(m map[string]any) []string {
				y, _ := m["year"].(float64)
				mo, _ := m["month"].(float64)
				cur := " " + str(m, "currency")
				return []string{fmt.Sprintf("%04d-%02d", int(y), int(mo)), str(m, "region"),
					num(m["salary"]) + cur, num(m["bonus"]), num(m["tax"]), num(m["totalExpense"])}
			},
			fields: func() []Field {
				months := make([]string, 12)
				for i := range months {
					months[i] = strconv.Itoa(i + 1)
				}
				return []Field{
					{Key: "year", Label: "Year", Kind: Int, Required: true},
					{Key: "month", Label: "Month", Kind: Select, Options: months},
					{Key: "region", Label: "Region", Required: true},
					{Key: "currency", Label: "Currency", Kind: Select, Options: currencies},
					{Key: "salary", Label: "Salary", Kind: Number, Required: true},
					{Key: "bonus", Label: "Bonus", Kind: Number},
					{Key: "retirementSavingEmployee", Label: "Retirement (you)", Kind: Number},
					{Key: "retirementSavingEmployer", Label: "Retirement (employer)", Kind: Number},
					{Key: "tax", Label: "Tax", Kind: Number},
					{Key: "houseRent", Label: "Rent", Kind: Number},
					{Key: "livingExpense", Label: "Living expenses", Kind: Number},
					{Key: "otherExpense", Label: "Other expenses", Kind: Number},
				}
			},
			prepare: func(vals map[string]any, _ *Ctx) error {
				if m, ok := vals["month"].(string); ok {
					n, _ := strconv.Atoi(m)
					vals["month"] = n
				}
				total := 0.0
				for _, k := range []string{"tax", "houseRent", "livingExpense", "otherExpense"} {
					if v, ok := vals[k].(float64); ok {
						total += v
					} else {
						vals[k] = 0.0
					}
				}
				for _, k := range []string{"bonus", "retirementSavingEmployee", "retirementSavingEmployer"} {
					if _, ok := vals[k]; !ok {
						vals[k] = 0.0
					}
				}
				vals["totalExpense"] = total
				return nil
			},
			label: func(m map[string]any) string { return fmt.Sprintf("%v-%v", m["year"], m["month"]) },
		},
	}
}

func shortAddr(a string) string {
	if len(a) > 12 {
		return a[:6] + "…" + a[len(a)-4:]
	}
	return a
}

func newFinancialScreen(ctx *Ctx) Screen {
	res := finResources()
	l := newList("Financial", []Column{{"SECTION", 14}, {"", 0}}, func() ([]Row, error) {
		return []Row{
			menuRow("deposits", "Deposits", "cash and fixed deposits"),
			menuRow("stocks", "Stocks", "US / HK / CN / JP / FR, live prices"),
			menuRow("crypto", "Crypto", "spot holdings, live prices"),
			menuRow("futures", "Futures", "manual positions + auto-tracked DEX wallets"),
			menuRow("cards", "Cards", "payment cards"),
			menuRow("salary", "Salary", "monthly salary and spending"),
		}, nil
	})
	l.enter = func(_ *ListScreen, r *Row) tea.Cmd {
		for _, rs := range res {
			if rs.key == r.ID {
				return push(finList(ctx, rs))
			}
		}
		return nil
	}
	l.actions = []Action{refreshPricesAction(ctx)}
	return l
}

func refreshPricesAction(ctx *Ctx) Action {
	return Action{Key: "p", Desc: "refresh prices", Run: func(l *ListScreen, _ *Row) tea.Cmd {
		return actThenReload(l, "Prices refreshed.", func() error {
			return ctx.C.JSON("POST", "/api/v1/financial/prices/refresh", nil, nil)
		})
	}}
}

func finList(ctx *Ctx, rs finResource) *ListScreen {
	l := newList(rs.title, rs.cols, func() ([]Row, error) {
		var items []map[string]any
		if err := ctx.C.JSON("GET", rs.path, nil, &items); err != nil {
			return nil, err
		}
		rows := make([]Row, 0, len(items))
		for _, m := range items {
			rows = append(rows, Row{ID: str(m, "id"), Data: m, Cells: rs.cells(m)})
		}
		return rows, nil
	})
	l.empty = rs.empty
	canEdit := func(r *Row) bool { return rs.editable == nil || rs.editable(r.Data) }
	edit := func(l *ListScreen, r *Row) tea.Cmd { return push(finForm(ctx, rs, l, r)) }
	l.enter = func(l *ListScreen, r *Row) tea.Cmd {
		if canEdit(r) {
			return edit(l, r)
		}
		return push(staticViewer(rs.label(r.Data), detailText(r.Data)))
	}
	l.actions = []Action{
		{Key: "n", Desc: "new", Run: func(l *ListScreen, _ *Row) tea.Cmd { return push(finForm(ctx, rs, l, nil)) }},
		{Key: "e", Desc: "edit", NeedsRow: true, When: canEdit, Run: edit},
		{Key: "i", Desc: "details", NeedsRow: true, Run: func(_ *ListScreen, r *Row) tea.Cmd {
			return push(staticViewer(rs.label(r.Data), detailText(r.Data)))
		}},
		{Key: "d", Desc: "delete", NeedsRow: true, Run: func(l *ListScreen, r *Row) tea.Cmd {
			prompt := fmt.Sprintf("Delete %s?", rs.label(r.Data))
			if rs.deletePrompt != nil {
				prompt = rs.deletePrompt(r.Data)
			}
			id := r.ID
			if rs.deleteID != nil {
				id = rs.deleteID(r.Data)
			}
			return confirm(prompt, actThenReload(l, "Deleted.", func() error {
				return ctx.C.JSON("DELETE", rs.path+"/"+id, nil, nil)
			}))
		}},
	}
	if rs.key == "salary" {
		l.actions = append(l.actions, Action{Key: "c", Desc: "full chart", Run: func(l *ListScreen, _ *Row) tea.Cmd {
			return push(salaryChart(l.rows))
		}})
		// Like the web page: the chart sits above the table when there's room.
		l.header = func(rows []Row, w, h int) string {
			chartH := min((h-14)/2, 10) // leave the table at least ~8 rows
			if chartH < 4 || len(rows) == 0 {
				return ""
			}
			return renderSalaryChart(salaryPoints(rows), w, chartH) + "\n"
		}
	}
	if rs.key == "stocks" || rs.key == "crypto" || rs.key == "futures" {
		l.actions = append(l.actions, refreshPricesAction(ctx))
	}
	l.footer = func(rows []Row) string { return finTotals(rows) }
	return l
}

// finTotals sums converted values (what the web app's portfolio totals use).
func finTotals(rows []Row) string {
	invested, current := map[string]float64{}, map[string]float64{}
	for _, r := range rows {
		cur := str(r.Data, "convertedCurrency")
		if cur == "" {
			continue
		}
		if v, ok := r.Data["convertedInvestAmount"].(float64); ok {
			invested[cur] += v
		}
		if v, ok := r.Data["convertedCurrentValue"].(float64); ok {
			current[cur] += v
		} else if v, ok := r.Data["convertedAmount"].(float64); ok {
			current[cur] += v
		}
	}
	var parts []string
	for _, cur := range sortedKeys(current) {
		s := fmt.Sprintf("Value %.2f %s", current[cur], cur)
		if inv := invested[cur]; inv > 0 {
			pct := (current[cur] - inv) / inv * 100
			s += fmt.Sprintf(" · invested %.2f · ", inv) + pnl(pct)
		}
		parts = append(parts, s)
	}
	if len(parts) == 0 {
		return ""
	}
	return stDim.Render("Total: ") + strings.Join(parts, "   ")
}

func finForm(ctx *Ctx, rs finResource, l *ListScreen, r *Row) *FormScreen {
	fields := rs.fields()
	title := "New " + strings.TrimSuffix(rs.title, "s")
	if r != nil {
		title = "Edit " + rs.label(r.Data)
		for i := range fields {
			f := &fields[i]
			switch f.Key {
			case "venue":
				f.Value = str(r.Data, "exchangeKind") + " · " + str(r.Data, "exchange")
			default:
				f.Value = valStr(r.Data[f.Key])
			}
		}
	} else {
		for i := range fields {
			if fields[i].Key == "year" {
				fields[i].Value = strconv.Itoa(nowYear())
			}
		}
	}
	return newForm(title, fields, func(vals map[string]any) (any, error) {
		if rs.prepare != nil {
			if err := rs.prepare(vals, ctx); err != nil {
				return nil, err
			}
		}
		if r == nil {
			return nil, ctx.C.JSON("POST", rs.path, vals, nil)
		}
		return nil, ctx.C.JSON("PUT", rs.path+"/"+r.ID, vals, nil)
	}, func(any) tea.Cmd {
		return tea.Batch(pop(true), toast("Saved."))
	})
}

// detailText lists a record's fields, hiding internal ids.
func detailText(m map[string]any) string {
	var b strings.Builder
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sortStrings(keys)
	for _, k := range keys {
		if k == "id" || k == "ownerUuid" || k == "ownerEmail" || strings.HasSuffix(k, "Id") || m[k] == nil {
			continue
		}
		fmt.Fprintf(&b, "%s  %s\n", stBold.Render(fit(k, 26)), valStr(m[k]))
	}
	return b.String()
}
