package tui

import (
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	tea "github.com/charmbracelet/bubbletea"

	"agent-cli/internal/client"
)

// trip wraps a trip row with the caller's access to it.
type trip struct {
	data   map[string]any
	shared bool
}

func (t trip) id() string    { return str(t.data, "id") }
func (t trip) title() string { return str(t.data, "title") }
func (t trip) owner() bool   { return !t.shared }
func (t trip) canWrite() bool {
	return !t.shared || str(t.data, "permission") == "WRITE"
}
func (t trip) sees(section string) bool { return !t.shared || boolOf(t.data, section) }

func tripOf(r *Row) trip {
	shared, _ := r.Data["_shared"].(bool)
	return trip{data: r.Data, shared: shared}
}

func newTripsScreen(ctx *Ctx) Screen {
	l := newList("Travel", []Column{{"TRIP", 0}, {"DATES", 25}, {"STOPS", 5}, {"ACCESS", 0}}, func() ([]Row, error) {
		var own, shared []map[string]any
		if err := ctx.C.JSON("GET", "/api/v1/travel", nil, &own); err != nil {
			return nil, err
		}
		// Sharing may be unavailable; still show my own trips.
		_ = ctx.C.JSON("GET", "/api/v1/travel/shared", nil, &shared)
		for _, s := range shared {
			s["_shared"] = true
		}
		all := append(own, shared...)
		sort.SliceStable(all, func(i, j int) bool { return str(all[i], "startDate") > str(all[j], "startDate") })
		rows := make([]Row, 0, len(all))
		for _, m := range all {
			stops, _ := m["stops"].([]any)
			access := "mine"
			if boolOf(m, "allowChat") {
				access += stGreen.Render(" · chat on")
			}
			if b, _ := m["_shared"].(bool); b {
				access = stYellow.Render("shared by "+str(m, "ownerEmail")) + stDim.Render(" · "+str(m, "permission"))
			}
			rows = append(rows, Row{ID: str(m, "id"), Data: m, Cells: []string{
				stBold.Render(str(m, "title")), str(m, "startDate") + " → " + str(m, "endDate"),
				fmt.Sprint(len(stops)), access}})
		}
		return rows, nil
	})
	l.empty = "No trips yet. Press n to add one."
	l.enter = func(_ *ListScreen, r *Row) tea.Cmd { return push(tripMenu(ctx, tripOf(r))) }
	l.actions = []Action{
		{Key: "n", Desc: "new trip", Run: func(l *ListScreen, _ *Row) tea.Cmd { return push(tripForm(ctx, nil)) }},
		{Key: "e", Desc: "edit", NeedsRow: true, When: func(r *Row) bool { return tripOf(r).canWrite() },
			Run: func(_ *ListScreen, r *Row) tea.Cmd { t := tripOf(r); return push(tripForm(ctx, &t)) }},
		{Key: "d", Desc: "delete", NeedsRow: true, When: func(r *Row) bool { return tripOf(r).owner() },
			Run: func(l *ListScreen, r *Row) tea.Cmd {
				t := tripOf(r)
				return confirm(fmt.Sprintf("Delete trip %q?\nIts files, photos and shares are deleted too.", t.title()),
					actThenReload(l, "Trip deleted.", func() error { return ctx.C.JSON("DELETE", "/api/v1/travel/"+t.id(), nil, nil) }))
			}},
		{Key: "l", Desc: "leave", NeedsRow: true, When: func(r *Row) bool { return tripOf(r).shared },
			Run: func(l *ListScreen, r *Row) tea.Cmd {
				t := tripOf(r)
				return confirm(fmt.Sprintf("Remove %q from your list?\nThe owner can share it again later.", t.title()),
					actThenReload(l, "Left trip.", func() error {
						return ctx.C.JSON("DELETE", "/api/v1/travel/"+t.id()+"/membership", nil, nil)
					}))
			}},
	}
	return l
}

func tripForm(ctx *Ctx, t *trip) *FormScreen {
	fields := []Field{
		{Key: "title", Label: "Title", Required: true},
		{Key: "startDate", Label: "Start date", Required: true, Placeholder: "YYYY-MM-DD"},
		{Key: "endDate", Label: "End date", Required: true, Placeholder: "YYYY-MM-DD"},
		{Key: "notes", Label: "Notes"},
	}
	if t == nil || t.owner() {
		fields = append(fields, Field{Key: "allowChat", Label: "Let chat read it", Kind: Toggle})
	}
	title := "New trip"
	if t != nil {
		title = "Edit " + t.title()
		for i := range fields {
			fields[i].Value = valStr(t.data[fields[i].Key])
		}
	}
	return newForm(title, fields, func(vals map[string]any) (any, error) {
		for _, k := range []string{"startDate", "endDate"} {
			if _, err := time.Parse("2006-01-02", vals[k].(string)); err != nil {
				return nil, fmt.Errorf("%s must look like 2026-04-01", k)
			}
		}
		if t == nil {
			vals["stops"] = []any{}
			return nil, ctx.C.JSON("POST", "/api/v1/travel", vals, nil)
		}
		return nil, ctx.C.JSON("PUT", "/api/v1/travel/"+t.id(), vals, nil)
	}, func(any) tea.Cmd { return tea.Batch(pop(true), toast("Trip saved.")) })
}

func tripMenu(ctx *Ctx, t trip) *ListScreen {
	l := newList(t.title(), []Column{{"SECTION", 12}, {"", 0}}, func() ([]Row, error) {
		rows := []Row{menuRow("overview", "Overview", "dates, stops, notes")}
		if t.sees("expense") {
			rows = append(rows, menuRow("expenses", "Expenses", "what the trip cost"))
		}
		rows = append(rows, menuRow("flights", "Flights", "status, gates and times"))
		if t.sees("files") {
			rows = append(rows, menuRow("files", "Files", "tickets, bookings, notes — preview or open"))
		}
		if t.sees("memories") {
			rows = append(rows, menuRow("memories", "Memories", "photo album"))
		}
		if t.owner() {
			rows = append(rows, menuRow("sharing", "Sharing", "who can see this trip"))
		} else {
			rows = append(rows, menuRow("access", "Your access", str(t.data, "permission")+" · shared by "+str(t.data, "ownerEmail")))
		}
		return rows, nil
	})
	l.enter = func(_ *ListScreen, r *Row) tea.Cmd {
		switch r.ID {
		case "overview":
			return push(staticViewerFn("Overview", func(w int) string { return tripOverview(t, w, ctx.Dark) }))
		case "expenses":
			return push(expensesViewer(ctx, t))
		case "flights":
			return push(flightsList(ctx, t))
		case "files":
			return push(filesList(ctx, t))
		case "memories":
			return push(newGallery(ctx, t))
		case "sharing":
			return push(sharesList(ctx, t))
		case "access":
			return push(staticViewer("Your access", fmt.Sprintf(
				"Shared by %s\nPermission: %s\nSections: %s\n\nPress l on the trip list to remove it from your list.",
				str(t.data, "ownerEmail"), str(t.data, "permission"), sectionsOf(t.data))))
		}
		return nil
	}
	return l
}

func staticViewerFn(title string, render func(w int) string) *ViewerScreen {
	v := newViewer(title, nil, func(_ any, w int) string { return render(w) })
	v.loaded = true
	return v
}

func sectionsOf(m map[string]any) string {
	var on []string
	for _, k := range []string{"expense", "memories", "files"} {
		if boolOf(m, k) {
			on = append(on, k)
		}
	}
	if len(on) == 0 {
		return "basic info only"
	}
	return "basic info + " + strings.Join(on, ", ")
}

var transportIcon = map[string]string{"PLANE": "✈", "TRAIN": "🚆", "BUS": "🚌", "FERRY": "⛴", "CAR": "🚗", "WALK": "🚶"}

func tripOverview(t trip, w int, dark bool) string {
	var md strings.Builder
	fmt.Fprintf(&md, "# %s\n\n**%s → %s**", t.title(), str(t.data, "startDate"), str(t.data, "endDate"))
	if t.shared {
		fmt.Fprintf(&md, "  \nShared by %s (%s)", str(t.data, "ownerEmail"), str(t.data, "permission"))
	}
	md.WriteString("\n\n## Stops\n\n")
	stops := maps(t.data["stops"])
	if len(stops) == 0 {
		md.WriteString("_No stops yet — add them in the web or iOS app._\n")
	}
	for i, s := range stops {
		via := ""
		if tr := str(s, "transport"); tr != "" {
			via = " — " + transportIcon[tr] + " " + strings.ToLower(tr)
			if fn := str(s, "flightNumber"); fn != "" {
				via += " " + fn
			}
		}
		fmt.Fprintf(&md, "%d. **%s**, %s%s\n", i+1, str(s, "city"), str(s, "country"), via)
		for _, x := range maps(s["transfers"]) {
			fmt.Fprintf(&md, "   - via %s %s\n", str(x, "city"), str(x, "flightNumber"))
		}
		if n := str(s, "notes"); n != "" {
			fmt.Fprintf(&md, "   - %s\n", n)
		}
	}
	if n := str(t.data, "notes"); n != "" {
		md.WriteString("\n## Notes\n\n" + n + "\n")
	}
	return markdown(md.String(), w, dark)
}

// ── Expenses ──────────────────────────────────────────────────────────────────

// CardNames maps payment card ids to names. Expenses only store the ids, so the
// names come from the user's own cards. Best effort: empty if the lookup fails.
func CardNames(c *client.Client) map[string]string {
	var cards []map[string]any
	_ = c.JSON("GET", "/api/v1/financial/cards", nil, &cards)
	names := make(map[string]string, len(cards))
	for _, card := range cards {
		names[str(card, "id")] = str(card, "cardName")
	}
	return names
}

// CardLabel renders an expense's creditCards ids as names. Ids that can't be
// resolved (deleted card, or another user's on a shared trip) collapse into one
// "unknown card" rather than showing raw UUIDs.
func CardLabel(ids any, names map[string]string) string {
	list, _ := ids.([]any)
	var out []string
	unknown := false
	for _, id := range list {
		if n := names[valStr(id)]; n != "" {
			out = append(out, n)
		} else {
			unknown = true
		}
	}
	if unknown {
		out = append(out, "unknown card")
	}
	return strings.Join(out, ", ")
}

func expensesViewer(ctx *Ctx, t trip) *ViewerScreen {
	type expenseData struct {
		items []any
		cards map[string]string // nil on shared trips: the owner's cards are never shown
	}
	return newViewer("Expenses", func() (any, error) {
		var d expenseData
		err := ctx.C.JSON("GET", "/api/v1/travel/"+t.id()+"/expenses", nil, &d.items)
		if err == nil && t.owner() {
			d.cards = CardNames(ctx.C)
		}
		return d, err
	}, func(data any, w int) string {
		d := data.(expenseData)
		return expensesText(d.items, d.cards)
	})
}

// expensesText renders expenses; a nil cards map hides the payment cards.
func expensesText(items []any, cards map[string]string) string {
	if len(items) == 0 {
		return stDim.Render("No expenses recorded.")
	}
	totals := map[string]float64{}
	var b strings.Builder
	first, _ := items[0].(map[string]any)
	if v, _ := first["__v"].(float64); v == 2 {
		cashback := 0.0
		line := func(date string, e map[string]any) {
			amts, _ := e["amounts"].(map[string]any)
			var parts []string
			keys := make([]string, 0, len(amts))
			for k := range amts {
				keys = append(keys, k)
			}
			sort.Strings(keys)
			for _, cur := range keys {
				f, _ := amts[cur].(float64)
				totals[cur] += f
				parts = append(parts, num(f)+" "+cur)
			}
			cb, _ := e["cashback"].(float64)
			cashback += cb
			extra := ""
			if cb != 0 {
				extra = stGreen.Render(fmt.Sprintf("  cashback %s", num(cb)))
			}
			if label := CardLabel(e["creditCards"], cards); cards != nil && label != "" {
				extra += stDim.Render("  " + label)
			}
			fmt.Fprintf(&b, "  %s  %s  %s%s\n", stDim.Render(fit(date, 10)), fit(str(e, "name"), 28), strings.Join(parts, ", "), extra)
		}
		if items := maps(first["itemExpenses"]); len(items) > 0 {
			b.WriteString(stTitle.Render("Whole trip") + "\n")
			for _, e := range items {
				line("", e)
			}
			b.WriteString("\n")
		}
		for _, g := range maps(first["dateExpenses"]) {
			entries := maps(g["entries"])
			if len(entries) == 0 {
				continue
			}
			b.WriteString(stTitle.Render(str(g, "date")) + "\n")
			for _, e := range entries {
				line("", e)
			}
			b.WriteString("\n")
		}
		if cashback != 0 {
			fmt.Fprintf(&b, "%s %s %s\n", stBold.Render("Cashback:"), num(cashback), str(first, "defaultCurrency"))
		}
	} else {
		for _, e := range maps(items) {
			f, _ := e["amount"].(float64)
			totals[str(e, "currency")] += f
			fmt.Fprintf(&b, "  %s  %s %s\n", fit(str(e, "category"), 20), num(f), str(e, "currency"))
		}
	}
	var parts []string
	for _, cur := range sortedKeys(totals) {
		parts = append(parts, fmt.Sprintf("%.2f %s", totals[cur], cur))
	}
	if len(parts) == 0 {
		return stDim.Render("No expenses recorded.")
	}
	return b.String() + "\n" + stBold.Render("Total: ") + strings.Join(parts, " + ")
}

// ── Flights ───────────────────────────────────────────────────────────────────

func flightsList(ctx *Ctx, t trip) *ListScreen {
	l := newList("Flights", []Column{{"FLIGHT", 8}, {"DATE", 11}, {"STATUS", 14}, {"FROM", 5}, {"DEPARTS", 17}, {"TO", 5}, {"ARRIVES", 17}}, func() ([]Row, error) {
		var items []map[string]any
		if err := ctx.C.JSON("GET", "/api/v1/travel/"+t.id()+"/flights", nil, &items); err != nil {
			return nil, err
		}
		rows := make([]Row, 0, len(items))
		for _, f := range items {
			d, _ := f["details"].(map[string]any)
			dep, _ := d["departure"].(map[string]any)
			arr, _ := d["arrival"].(map[string]any)
			status := str(d, "status")
			if status == "" {
				status = str(f, "status")
			}
			if boolOf(f, "refreshing") {
				status = stYellow.Render("refreshing…")
			}
			date := str(f, "flightDate")
			if boolOf(f, "dateAssumed") {
				date += "?"
			}
			rows = append(rows, Row{ID: str(f, "id"), Data: f, Cells: []string{
				stBold.Render(str(f, "flightNumber")), date, orDash(status),
				orDash(str(dep, "iata")), orDash(movementTime(dep)), orDash(str(arr, "iata")), orDash(movementTime(arr))}})
		}
		return rows, nil
	})
	l.empty = "No flights. Add a flight number to a stop in the web or iOS app."
	l.poll = func(rows []Row) bool {
		for _, r := range rows {
			if boolOf(r.Data, "refreshing") {
				return true
			}
		}
		return false
	}
	l.interval = 5 * time.Second
	l.enter = func(_ *ListScreen, r *Row) tea.Cmd {
		return push(staticViewer(str(r.Data, "flightNumber"), flightText(r.Data)))
	}
	if t.canWrite() {
		l.actions = []Action{{Key: "u", Desc: "update status", NeedsRow: true,
			When: func(r *Row) bool { return !boolOf(r.Data, "refreshing") },
			Run: func(l *ListScreen, r *Row) tea.Cmd {
				return actThenReload(l, "Looking up the latest details…", func() error {
					return ctx.C.JSON("POST", "/api/v1/travel/"+t.id()+"/flights/"+r.ID+"/refresh", nil, nil)
				})
			}}}
	}
	return l
}

// movementTime shows "MM-DD HH:MM" from an ISO local time with offset.
func movementTime(m map[string]any) string {
	s := str(m, "estimated")
	if s == "" {
		s = str(m, "scheduled")
	}
	if len(s) >= 16 {
		return s[5:10] + " " + s[11:16]
	}
	return s
}

func flightText(f map[string]any) string {
	var b strings.Builder
	d, _ := f["details"].(map[string]any)
	row := func(k, v string) {
		if v != "" {
			fmt.Fprintf(&b, "%s  %s\n", stBold.Render(fit(k, 14)), v)
		}
	}
	row("Flight", str(f, "flightNumber"))
	date := str(f, "flightDate")
	if boolOf(f, "dateAssumed") {
		date += stDim.Render("  (assumed from the trip dates)")
	}
	row("Date", date)
	row("Status", str(d, "status"))
	row("Airline", str(d, "airline"))
	row("Aircraft", strings.TrimSpace(str(d, "aircraftModel")+" "+str(d, "aircraftReg")))
	if v, ok := d["durationMinutes"].(float64); ok {
		row("Duration", fmt.Sprintf("%dh %02dm", int(v)/60, int(v)%60))
	}
	for _, side := range []string{"departure", "arrival"} {
		m, _ := d[side].(map[string]any)
		if m == nil {
			continue
		}
		b.WriteString("\n" + stTitle.Render(strings.ToUpper(side[:1])+side[1:]) + "\n")
		row("Airport", strings.TrimSpace(str(m, "iata")+"  "+str(m, "airport")))
		row("Scheduled", str(m, "scheduled"))
		row("Estimated", str(m, "estimated"))
		row("Terminal", str(m, "terminal"))
		row("Gate", str(m, "gate"))
		row("Check-in", str(m, "checkInDesk"))
		row("Baggage belt", str(m, "baggageBelt"))
	}
	if d == nil {
		b.WriteString("\n" + stDim.Render("No details yet. Press esc, then u to look them up."))
	}
	if at := str(f, "fetchedAt"); at != "" {
		b.WriteString("\n" + stDim.Render("Updated "+shortTime(at)))
	}
	return b.String()
}

// ── Sharing ───────────────────────────────────────────────────────────────────

func sharesList(ctx *Ctx, t trip) *ListScreen {
	base := "/api/v1/travel/" + t.id() + "/shares"
	l := newList("Sharing", []Column{{"PERSON", 0}, {"PERMISSION", 10}, {"SECTIONS", 0}}, func() ([]Row, error) {
		var items []map[string]any
		if err := ctx.C.JSON("GET", base, nil, &items); err != nil {
			return nil, err
		}
		rows := make([]Row, 0, len(items))
		for _, s := range items {
			rows = append(rows, Row{ID: str(s, "id"), Data: s, Cells: []string{
				stBold.Render(str(s, "granteeEmail")), str(s, "permission"), sectionsOf(s)}})
		}
		return rows, nil
	})
	l.empty = "Not shared with anyone. Press a to share it."
	shareForm := func(r *Row) *FormScreen {
		fields := []Field{}
		if r == nil {
			fields = append(fields, Field{Key: "email", Label: "Their email", Required: true, Placeholder: "must be a registered user"})
		}
		fields = append(fields,
			Field{Key: "permission", Label: "Permission", Kind: Select, Options: []string{"READ", "WRITE"}},
			Field{Key: "expense", Label: "Show expenses", Kind: Toggle},
			Field{Key: "memories", Label: "Show memories", Kind: Toggle},
			Field{Key: "files", Label: "Show files", Kind: Toggle},
		)
		title := "Share trip"
		if r != nil {
			title = "Edit " + str(r.Data, "granteeEmail")
			for i := range fields {
				fields[i].Value = valStr(r.Data[fields[i].Key])
			}
		}
		return newForm(title, fields, func(vals map[string]any) (any, error) {
			if r == nil {
				return nil, ctx.C.JSON("POST", base, vals, nil)
			}
			return nil, ctx.C.JSON("PATCH", base+"/"+r.ID, vals, nil)
		}, func(any) tea.Cmd { return tea.Batch(pop(true), toast("Sharing updated.")) })
	}
	l.enter = func(_ *ListScreen, r *Row) tea.Cmd { return push(shareForm(r)) }
	l.actions = []Action{
		{Key: "a", Desc: "share with someone", Run: func(*ListScreen, *Row) tea.Cmd { return push(shareForm(nil)) }},
		{Key: "d", Desc: "stop sharing", NeedsRow: true, Run: func(l *ListScreen, r *Row) tea.Cmd {
			return confirm(fmt.Sprintf("Stop sharing with %s?", str(r.Data, "granteeEmail")),
				actThenReload(l, "Stopped sharing.", func() error { return ctx.C.JSON("DELETE", base+"/"+r.ID, nil, nil) }))
		}},
	}
	return l
}

// ── Files ─────────────────────────────────────────────────────────────────────

func filesList(ctx *Ctx, t trip) *ListScreen {
	base := "/api/v1/travel/" + t.id() + "/files"
	l := newList("Files", []Column{{"NAME", 0}, {"CATEGORY", 14}, {"TYPE", 8}, {"SIZE", 9}, {"ADDED", 16}}, func() ([]Row, error) {
		var items []map[string]any
		if err := ctx.C.JSON("GET", base, nil, &items); err != nil {
			return nil, err
		}
		rows := make([]Row, 0, len(items))
		for _, f := range items {
			size, _ := f["sizeBytes"].(float64)
			rows = append(rows, Row{ID: str(f, "id"), Data: f, Cells: []string{
				stBold.Render(str(f, "filename")), orDash(str(f, "category")), str(f, "fileType"),
				humanSize(size), shortTime(str(f, "createdAt"))}})
		}
		return rows, nil
	})
	l.empty = "No files yet."
	if t.canWrite() {
		l.empty += " Press u to upload one."
	}
	l.enter = func(_ *ListScreen, r *Row) tea.Cmd { return push(fileViewer(ctx, t, r.Data)) }
	quick := func(browser bool) func(*ListScreen, *Row) tea.Cmd {
		return func(l *ListScreen, r *Row) tea.Cmd {
			f := r.Data
			return request(l.id, "act", func() (any, error) {
				data, err := downloadFile(ctx, t.id(), str(f, "id"))
				if err != nil {
					return nil, err
				}
				return openCmd(ctx, f, data, browser), nil
			})
		}
	}
	l.actions = []Action{
		{Key: "o", Desc: "open in app", NeedsRow: true, Run: quick(false)},
		{Key: "b", Desc: "open in browser", NeedsRow: true, Run: quick(true)},
	}
	if t.canWrite() {
		l.actions = append(l.actions,
			Action{Key: "u", Desc: "upload", Run: func(*ListScreen, *Row) tea.Cmd { return push(uploadForm(ctx, base)) }},
			Action{Key: "e", Desc: "rename", NeedsRow: true, Run: func(_ *ListScreen, r *Row) tea.Cmd {
				return push(newForm("Edit "+str(r.Data, "filename"), []Field{
					{Key: "filename", Label: "Name", Required: true, Value: str(r.Data, "filename")},
					{Key: "category", Label: "Category", Value: str(r.Data, "category")},
				}, func(vals map[string]any) (any, error) {
					return nil, ctx.C.JSON("PATCH", base+"/"+r.ID, vals, nil)
				}, func(any) tea.Cmd { return tea.Batch(pop(true), toast("File updated.")) }))
			}},
			Action{Key: "d", Desc: "delete", NeedsRow: true, Run: func(l *ListScreen, r *Row) tea.Cmd {
				return confirm(fmt.Sprintf("Delete %s?", str(r.Data, "filename")),
					actThenReload(l, "File deleted.", func() error { return ctx.C.JSON("DELETE", base+"/"+r.ID, nil, nil) }))
			}},
		)
	}
	return l
}

func uploadForm(ctx *Ctx, base string) *FormScreen {
	return newForm("Upload file", []Field{
		{Key: "path", Label: "File path", Required: true, Placeholder: "~/Documents/booking.pdf (PDF, HTML, Markdown, TXT · max 8 MB)"},
		{Key: "category", Label: "Category", Placeholder: "optional, e.g. Tickets"},
	}, func(vals map[string]any) (any, error) {
		p := expandHome(vals["path"].(string))
		st, err := os.Stat(p)
		if err != nil {
			return nil, fmt.Errorf("can't read %s", p)
		}
		if st.Size() > 8<<20 {
			return nil, fmt.Errorf("%s is %s; the limit is 8 MB", filepath.Base(p), humanSize(float64(st.Size())))
		}
		cat, _ := vals["category"].(string)
		return nil, ctx.C.Upload(base, "file", p, map[string]string{"category": cat}, nil)
	}, func(any) tea.Cmd { return tea.Batch(pop(true), toast("Uploaded.")) })
}

func expandHome(p string) string {
	p = strings.Trim(strings.TrimSpace(p), `"'`)
	if strings.HasPrefix(p, "~/") {
		if home, err := os.UserHomeDir(); err == nil {
			return filepath.Join(home, p[2:])
		}
	}
	return p
}
