package cmd

import (
	"fmt"
	"os"
	"strings"

	"golang.org/x/term"

	"agent-cli/internal/tui"
)

// picker describes how to find one item of a kind by ID, by name, or by
// choosing it from an arrow-key list.
type picker struct {
	noun  string
	list  func() ([]map[string]any, error)
	label func(m map[string]any) string // what a typed name is matched against
	cols  []tui.Column
	cells func(m map[string]any) []string
}

func interactive() bool {
	return term.IsTerminal(int(os.Stdin.Fd())) && term.IsTerminal(int(os.Stdout.Fd()))
}

// argAt returns args[i] or "" when it's missing.
func argAt(args []string, i int) string {
	if i < len(args) {
		return args[i]
	}
	return ""
}

// resolve turns an ID, a (partial) name, or nothing into one item. With no
// match or several matches it opens a picker when running in a terminal.
func resolve(p picker, arg string) (map[string]any, error) {
	items, err := p.list()
	if err != nil {
		return nil, err
	}
	if len(items) == 0 {
		return nil, fmt.Errorf("you have no %ss", p.noun)
	}
	candidates := items
	if arg != "" {
		q := strings.ToLower(strings.TrimSpace(arg))
		var exact, partial []map[string]any
		for _, m := range items {
			if str(m, "id") == arg {
				return m, nil
			}
			l := strings.ToLower(p.label(m))
			switch {
			case l == q:
				exact = append(exact, m)
			case strings.Contains(l, q):
				partial = append(partial, m)
			}
		}
		switch {
		case len(exact) == 1:
			return exact[0], nil
		case len(exact) > 1:
			candidates = exact
		case len(partial) == 1:
			return partial[0], nil
		case len(partial) > 1:
			candidates = partial
		default:
			return nil, fmt.Errorf("no %s matches %q", p.noun, arg)
		}
	}
	if !interactive() {
		if arg == "" {
			return nil, fmt.Errorf("which %s? pass its name or ID (no terminal to pick from)", p.noun)
		}
		names := make([]string, 0, len(candidates))
		for _, m := range candidates {
			names = append(names, fmt.Sprintf("%q (%s)", p.label(m), str(m, "id")))
		}
		return nil, fmt.Errorf("%q matches several %ss: %s", arg, p.noun, strings.Join(names, ", "))
	}
	rows := make([]tui.Row, len(candidates))
	for i, m := range candidates {
		rows[i] = tui.Row{Cells: p.cells(m)}
	}
	title := "Choose a " + p.noun
	if arg != "" {
		title += fmt.Sprintf(" matching %q", arg)
	}
	i, err := tui.Pick(title, p.cols, rows)
	if err != nil {
		return nil, err
	}
	return candidates[i], nil
}

func resolveID(p picker, arg string) (string, error) {
	m, err := resolve(p, arg)
	if err != nil {
		return "", err
	}
	return str(m, "id"), nil
}

func listOf(path string) func() ([]map[string]any, error) {
	return func() ([]map[string]any, error) {
		var items []map[string]any
		err := newClient().JSON("GET", path, nil, &items)
		return items, err
	}
}

// ── Pickers ───────────────────────────────────────────────────────────────────

func conversationPicker(archived bool) picker {
	path := "/api/v1/agent/conversations"
	if archived {
		path += "/archived"
	}
	return picker{
		noun: "conversation", list: listOf(path),
		label: func(m map[string]any) string { return str(m, "title") },
		cols:  []tui.Column{{Title: "TITLE"}, {Title: "MESSAGES", Width: 9}, {Title: "CREATED", Width: 20}},
		cells: func(m map[string]any) []string {
			t := str(m, "title")
			if t == "" {
				t = "(untitled)"
			}
			return []string{tui.Bold(t), num(m["messageCount"]), str(m, "createdAt")}
		},
	}
}

func workflowPicker() picker {
	return picker{
		noun: "workflow", list: listOf("/api/v1/workflow"),
		label: func(m map[string]any) string { return str(m, "name") },
		cols:  []tui.Column{{Title: "NAME"}, {Title: "PATTERN", Width: 18}},
		cells: func(m map[string]any) []string { return []string{tui.Bold(str(m, "name")), str(m, "agentPattern")} },
	}
}

func runPicker(workflowID string) picker {
	return picker{
		noun: "run", list: listOf("/api/v1/workflow/" + workflowID + "/runs"),
		label: func(m map[string]any) string { return str(m, "userInput") },
		cols:  []tui.Column{{Title: "STATUS", Width: 10}, {Title: "STARTED", Width: 20}, {Title: "INPUT"}},
		cells: func(m map[string]any) []string {
			return []string{str(m, "status"), str(m, "startedAt"), strings.ReplaceAll(str(m, "userInput"), "\n", " ")}
		},
	}
}

// resolveRun accepts a run ID directly; otherwise it asks for the workflow, then the run.
func resolveRun(arg string) (string, error) {
	if looksLikeID(arg) {
		return arg, nil
	}
	if arg != "" && !interactive() {
		return "", fmt.Errorf("pass a run ID (runs have no names)")
	}
	wf, err := resolveID(workflowPicker(), "")
	if err != nil {
		return "", err
	}
	return resolveID(runPicker(wf), arg)
}

func looksLikeID(s string) bool {
	return len(s) >= 32 && strings.Count(s, "-") == 4
}

func tripPicker() picker {
	return picker{
		noun: "trip",
		list: func() ([]map[string]any, error) {
			c := newClient()
			var own, shared []map[string]any
			if err := c.JSON("GET", "/api/v1/travel", nil, &own); err != nil {
				return nil, err
			}
			_ = c.JSON("GET", "/api/v1/travel/shared", nil, &shared)
			for _, s := range shared {
				s["_shared"] = true
			}
			return append(own, shared...), nil
		},
		label: func(m map[string]any) string { return str(m, "title") },
		cols:  []tui.Column{{Title: "TRIP"}, {Title: "DATES", Width: 25}, {Title: "ACCESS"}},
		cells: func(m map[string]any) []string {
			access := "mine"
			if b, _ := m["_shared"].(bool); b {
				access = "shared by " + str(m, "ownerEmail")
			}
			return []string{tui.Bold(str(m, "title")), str(m, "startDate") + " → " + str(m, "endDate"), access}
		},
	}
}

func sharePicker(tripID string) picker {
	return picker{
		noun: "share", list: listOf("/api/v1/travel/" + tripID + "/shares"),
		label: func(m map[string]any) string { return str(m, "granteeEmail") },
		cols:  []tui.Column{{Title: "PERSON"}, {Title: "PERMISSION", Width: 10}},
		cells: func(m map[string]any) []string {
			return []string{tui.Bold(str(m, "granteeEmail")), str(m, "permission")}
		},
	}
}

func filePicker(tripID string) picker {
	return picker{
		noun: "file", list: listOf("/api/v1/travel/" + tripID + "/files"),
		label: func(m map[string]any) string { return str(m, "filename") },
		cols:  []tui.Column{{Title: "NAME"}, {Title: "CATEGORY", Width: 14}, {Title: "TYPE", Width: 8}},
		cells: func(m map[string]any) []string {
			return []string{tui.Bold(str(m, "filename")), str(m, "category"), str(m, "fileType")}
		},
	}
}

func flightPicker(tripID string) picker {
	return picker{
		noun: "flight", list: listOf("/api/v1/travel/" + tripID + "/flights"),
		label: func(m map[string]any) string { return str(m, "flightNumber") },
		cols:  []tui.Column{{Title: "FLIGHT", Width: 10}, {Title: "DATE", Width: 12}, {Title: "STATUS"}},
		cells: func(m map[string]any) []string {
			return []string{tui.Bold(str(m, "flightNumber")), str(m, "flightDate"), str(m, "status")}
		},
	}
}

// financialPicker builds a picker for one financial collection, keyed by its base path.
func financialPicker(path string) picker {
	noun := strings.TrimSuffix(path[strings.LastIndex(path, "/")+1:], "s")
	p := picker{noun: noun, list: listOf(path)}
	switch noun {
	case "deposit":
		p.label = func(m map[string]any) string { return str(m, "platform") }
		p.cols = []tui.Column{{Title: "PLATFORM"}, {Title: "AMOUNT", Width: 20}}
		p.cells = func(m map[string]any) []string {
			return []string{tui.Bold(str(m, "platform")), num(m["amount"]) + " " + str(m, "currency")}
		}
	case "card":
		p.label = func(m map[string]any) string { return str(m, "bank") + " " + str(m, "cardName") }
		p.cols = []tui.Column{{Title: "BANK"}, {Title: "CARD"}}
		p.cells = func(m map[string]any) []string { return []string{str(m, "bank"), tui.Bold(str(m, "cardName"))} }
	case "salary":
		p.noun = "salary record"
		p.label = func(m map[string]any) string { return fmt.Sprintf("%v-%02v", m["year"], m["month"]) }
		p.cols = []tui.Column{{Title: "PERIOD", Width: 10}, {Title: "REGION"}}
		p.cells = func(m map[string]any) []string {
			y, _ := m["year"].(float64)
			mo, _ := m["month"].(float64)
			return []string{fmt.Sprintf("%04d-%02d", int(y), int(mo)), str(m, "region")}
		}
	case "future":
		p.label = func(m map[string]any) string { return str(m, "symbol") }
		p.cols = []tui.Column{{Title: "SYMBOL", Width: 14}, {Title: "SIDE", Width: 6}, {Title: "VENUE"}}
		p.cells = func(m map[string]any) []string {
			return []string{tui.Bold(str(m, "symbol")), str(m, "side"), str(m, "exchange")}
		}
	default: // stock, crypto
		p.label = func(m map[string]any) string { return str(m, "symbol") + " " + str(m, "name") }
		p.cols = []tui.Column{{Title: "SYMBOL", Width: 12}, {Title: "NAME"}}
		p.cells = func(m map[string]any) []string { return []string{tui.Bold(str(m, "symbol")), str(m, "name")} }
	}
	return p
}
