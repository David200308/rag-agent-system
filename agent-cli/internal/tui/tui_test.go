package tui

import (
	"strings"
	"testing"
)

func TestSanitizeTextDropsEscapes(t *testing.T) {
	in := "Trip\x1b]0;pwned\a to \x1b[31mTokyo\u009b\x9b\nline2\tok"
	out := sanitizeText(in)
	if strings.ContainsAny(out, "\x1b\a\u009b\ufffd") || strings.Contains(out, "\x9b") {
		t.Fatalf("control characters survived: %q", out)
	}
	if !strings.Contains(out, "\nline2\tok") {
		t.Fatalf("newline/tab should be kept: %q", out)
	}
	if got := str(map[string]any{"t": "a\x1bb"}, "t"); got != "ab" {
		t.Fatalf("str() didn't sanitize: %q", got)
	}
}

func TestLocalName(t *testing.T) {
	cases := []struct {
		name, kind, want string
	}{
		{"boarding.pdf", "pdf", "boarding.pdf"},
		{"page.html", "html", "page.html.txt"}, // HTML never opens as a live page
		{"../../etc/passwd", "text", "passwd.txt"},
		{"notes", "markdown", "notes.md"},
		{"", "pdf", "file.pdf"},
	}
	for _, c := range cases {
		got := localName(map[string]any{"filename": c.name, "fileType": c.kind})
		if got != c.want {
			t.Errorf("localName(%q, %s) = %q, want %q", c.name, c.kind, got, c.want)
		}
	}
}

func TestExpensesTextV2Totals(t *testing.T) {
	data := []any{map[string]any{
		"__v": 2.0, "defaultCurrency": "HKD",
		"itemExpenses": []any{map[string]any{"name": "Flight", "amounts": map[string]any{"HKD": 3000.0}, "cashback": 30.0,
			"creditCards": []any{"id-1", "id-gone"}}},
		"dateExpenses": []any{map[string]any{"date": "2026-04-01", "entries": []any{
			map[string]any{"name": "Ramen", "amounts": map[string]any{"JPY": 1200.0, "HKD": 5.0}},
		}}},
	}}
	out := expensesText(data, map[string]string{"id-1": "Sapphire"})
	for _, want := range []string{"3005.00 HKD", "1200.00 JPY", "Ramen", "2026-04-01", "Sapphire, unknown card"} {
		if !strings.Contains(out, want) {
			t.Errorf("missing %q in:\n%s", want, out)
		}
	}
	if strings.Contains(out, "id-") {
		t.Errorf("raw card id shown:\n%s", out)
	}
	if shared := expensesText(data, nil); strings.Contains(shared, "card") || strings.Contains(shared, "id-") {
		t.Errorf("cards shown on a shared trip:\n%s", shared)
	}
}

func TestFormTypedValues(t *testing.T) {
	f := newForm("t", []Field{
		{Key: "name", Label: "Name", Required: true, Value: "Card"},
		{Key: "limit", Label: "Limit", Kind: Number, Value: "1,500.5"},
		{Key: "year", Label: "Year", Kind: Int, Value: "2026"},
		{Key: "types", Label: "Types", Kind: List, Value: "Credit, Debit ,"},
		{Key: "on", Label: "On", Kind: Toggle, Value: "true"},
		{Key: "addr", Label: "Addr", Required: true, Show: func(v map[string]string) bool { return v["name"] == "x" }},
	}, nil, nil)
	vals, err := f.typed()
	if err != nil {
		t.Fatal(err)
	}
	if vals["limit"] != 1500.5 || vals["year"] != 2026 || vals["on"] != true {
		t.Fatalf("bad conversion: %#v", vals)
	}
	if got := vals["types"].([]string); len(got) != 2 || got[1] != "Debit" {
		t.Fatalf("list = %#v", got)
	}
	if _, ok := vals["addr"]; ok {
		t.Fatal("hidden field must not be sent")
	}

	f.inputs[0].SetValue("")
	if _, err := f.typed(); err == nil {
		t.Fatal("expected required-field error")
	}
}

func TestListFilter(t *testing.T) {
	l := newList("x", []Column{{"A", 0}}, nil)
	l.rows = []Row{{Cells: []string{"Japan Trip"}}, {Cells: []string{"Paris"}}, {Cells: []string{stBold.Render("Tokyo japan")}}}
	l.filter.SetValue("JAP")
	l.applyFilter()
	if len(l.view) != 2 {
		t.Fatalf("filter matched %d rows, want 2", len(l.view))
	}
}
