package cmd

import (
	"strings"
	"testing"
)

func testPicker(items ...map[string]any) picker {
	return picker{
		noun:  "trip",
		list:  func() ([]map[string]any, error) { return items, nil },
		label: func(m map[string]any) string { return str(m, "title") },
	}
}

// Tests run without a terminal, so resolve must never open a picker here.
func TestResolveByIDAndName(t *testing.T) {
	p := testPicker(
		map[string]any{"id": "11111111-1111-1111-1111-111111111111", "title": "Japan Trip"},
		map[string]any{"id": "22222222-2222-2222-2222-222222222222", "title": "Japan Trip 2"},
		map[string]any{"id": "33333333-3333-3333-3333-333333333333", "title": "Paris"},
	)
	cases := map[string]string{
		"33333333-3333-3333-3333-333333333333": "Paris",
		"paris":                                "Paris",
		"japan trip":                           "Japan Trip", // exact beats partial
		"trip 2":                               "Japan Trip 2",
	}
	for arg, want := range cases {
		m, err := resolve(p, arg)
		if err != nil || str(m, "title") != want {
			t.Errorf("resolve(%q) = %v, %v; want %s", arg, str(m, "title"), err, want)
		}
	}
	if _, err := resolve(p, "japan"); err == nil || !strings.Contains(err.Error(), "several") {
		t.Errorf("ambiguous name should list matches, got %v", err)
	}
	if _, err := resolve(p, "rome"); err == nil {
		t.Error("unknown name should fail")
	}
	if _, err := resolve(p, ""); err == nil {
		t.Error("missing arg without a terminal should fail")
	}
}

func TestSafeBase(t *testing.T) {
	for in, want := range map[string]string{"../../.bashrc": ".bashrc", `..\..\x.pdf`: "x.pdf", "..": "download", "": "download"} {
		if got := safeBase(in); got != want {
			t.Errorf("safeBase(%q) = %q, want %q", in, got, want)
		}
	}
}
