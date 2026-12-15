package tui

import (
	"strings"
	"testing"

	"github.com/charmbracelet/lipgloss"
)

func agent(id float64, name, role, kind string) map[string]any {
	return map[string]any{"id": id, "name": name, "role": role, "nodeKind": kind}
}
func edge(from, to float64, label string) map[string]any {
	return map[string]any{"sourceNodeId": from, "targetNodeId": to, "branchLabel": label}
}

func testGraphs() map[string]*wfGraph {
	orch := map[string]any{"agentPattern": "ORCHESTRATOR"}
	seq := map[string]any{"agentPattern": "TEAM", "teamExecMode": "SEQUENTIAL"}
	par := map[string]any{"agentPattern": "TEAM", "teamExecMode": "PARALLEL"}
	gr := map[string]any{"agentPattern": "GRAPH"}
	subs := []map[string]any{agent(1, "Lead", "MAIN", ""), agent(2, "UX Designer", "SUB", ""), agent(3, "前端工程师", "SUB", ""), agent(4, "Reviewer", "SUB", "")}
	return map[string]*wfGraph{
		"orchestrator": buildGraph(orch, subs, nil),
		"sequential":   buildGraph(seq, subs, nil),
		"parallel":     buildGraph(par, subs, nil),
		"branching": buildGraph(gr, []map[string]any{
			agent(1, "Draft", "PEER", "AGENT"), agent(2, "Good?", "PEER", "CONDITION"),
			agent(3, "Publish", "PEER", "AGENT"), agent(4, "Fix", "PEER", "AGENT"), agent(5, "Done", "PEER", "END"),
		}, []map[string]any{edge(1, 2, ""), edge(2, 3, "approve"), edge(2, 4, "reject"), edge(4, 2, ""), edge(3, 5, ""), edge(1, 5, "")}),
		"crossing": buildGraph(gr, []map[string]any{
			agent(1, "A", "PEER", "AGENT"), agent(2, "B", "PEER", "AGENT"), agent(3, "C", "PEER", "AGENT"), agent(4, "D", "PEER", "AGENT"),
		}, []map[string]any{edge(1, 3, ""), edge(1, 4, ""), edge(2, 3, ""), edge(2, 4, "")}),
		"self-loop": buildGraph(gr, []map[string]any{agent(1, "A", "PEER", "AGENT")}, []map[string]any{edge(1, 1, "again")}),
		"empty":     buildGraph(gr, nil, nil),
	}
}

func TestGraphFitsAndShowsEveryNode(t *testing.T) {
	for name, g := range testGraphs() {
		t.Logf("%s\n%s", name, g.render(100, 100))
		for _, w := range []int{40, 60, 100, 160} {
			for _, h := range []int{3, 6, 10, 100} {
				out := g.render(w, h)
				if n := strings.Count(out, "\n") + 1; n > h {
					t.Errorf("%s %dx%d: %d lines", name, w, h, n)
				}
				for _, l := range strings.Split(out, "\n") {
					if lipgloss.Width(l) > w {
						t.Errorf("%s %dx%d: line too wide: %q", name, w, h, l)
					}
				}
				if w >= 100 && h == 100 {
					for _, n := range g.nodes {
						if !strings.Contains(out, n.name) {
							t.Errorf("%s: %q missing", name, n.name)
						}
					}
				}
			}
		}
	}
}

func TestGraphEdges(t *testing.T) {
	gs := testGraphs()
	for name, want := range map[string]int{"orchestrator": 3, "sequential": 3, "parallel": 0, "branching": 6} {
		if got := len(gs[name].edges); got != want {
			t.Errorf("%s: %d edges, want %d", name, got, want)
		}
	}
	out := gs["branching"].render(100, 100)
	for _, want := range []string{"approve", "reject", "loop: Fix → Good?"} {
		if !strings.Contains(out, want) {
			t.Errorf("missing %q in:\n%s", want, out)
		}
	}
}

func TestRunsListShowsGraphWithoutRuns(t *testing.T) {
	l := newList("wf", []Column{{"A", 0}}, nil)
	l.loaded = true
	l.header = func([]Row, int, int) string { return "GRAPH" }
	if out := l.View(80, 30); !strings.Contains(out, "GRAPH") || !strings.Contains(out, l.empty) {
		t.Fatalf("header hidden on an empty list:\n%s", out)
	}
}
