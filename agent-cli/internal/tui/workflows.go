package tui

import (
	"encoding/json"
	"fmt"
	"strings"
	"sync/atomic"
	"time"

	tea "github.com/charmbracelet/bubbletea"
)

func newWorkflowsScreen(ctx *Ctx) Screen {
	l := newList("Workflows", []Column{{"NAME", 0}, {"PATTERN", 18}, {"CREATED", 16}}, func() ([]Row, error) {
		var items []map[string]any
		if err := ctx.C.JSON("GET", "/api/v1/workflow", nil, &items); err != nil {
			return nil, err
		}
		rows := make([]Row, 0, len(items))
		for _, w := range items {
			rows = append(rows, Row{ID: str(w, "id"), Data: w, Cells: []string{
				stBold.Render(str(w, "name")), str(w, "agentPattern"), shortTime(str(w, "createdAt"))}})
		}
		return rows, nil
	})
	l.empty = "No workflows yet. Create them in the web app."
	l.enter = func(_ *ListScreen, r *Row) tea.Cmd { return push(runsList(ctx, r)) }
	l.actions = []Action{
		{Key: "i", Desc: "details", NeedsRow: true, Run: func(_ *ListScreen, r *Row) tea.Cmd {
			return push(workflowDetail(ctx, r))
		}},
		{Key: "d", Desc: "delete", NeedsRow: true, Run: func(l *ListScreen, r *Row) tea.Cmd {
			return confirm(fmt.Sprintf("Delete workflow %q and its run history?", ansiStrip(r.Cells[0])),
				actThenReload(l, "Workflow deleted.", func() error {
					return ctx.C.JSON("DELETE", "/api/v1/workflow/"+r.ID, nil, nil)
				}))
		}},
	}
	return l
}

func workflowDetail(ctx *Ctx, r *Row) *ViewerScreen {
	id := r.ID
	return newViewer(ansiStrip(r.Cells[0]), func() (any, error) {
		var agents []map[string]any
		err := ctx.C.JSON("GET", "/api/v1/workflow/"+id+"/agents", nil, &agents)
		return agents, err
	}, func(data any, w int) string {
		var b strings.Builder
		wf := r.Data
		fmt.Fprintf(&b, "%s  %s\n", stBold.Render("Pattern:"), str(wf, "agentPattern"))
		if d := str(wf, "description"); d != "" {
			fmt.Fprintf(&b, "%s  %s\n", stBold.Render("Description:"), d)
		}
		fmt.Fprintf(&b, "%s  %s\n\n", stBold.Render("Created:"), shortTime(str(wf, "createdAt")))
		agents, _ := data.([]map[string]any)
		b.WriteString(stTitle.Render(fmt.Sprintf("Agents (%d)", len(agents))) + "\n")
		for _, a := range agents {
			fmt.Fprintf(&b, "  • %s  %s\n", stBold.Render(str(a, "name")), stDim.Render(str(a, "role")))
		}
		return b.String()
	})
}

// fetchRuns returns a workflow's most recent runs. The endpoint answers with a
// Spring Page ({"content": [...], ...}), not a bare array.
func fetchRuns(ctx *Ctx, wfID string) ([]map[string]any, error) {
	var page struct {
		Content []map[string]any `json:"content"`
	}
	err := ctx.C.JSON("GET", "/api/v1/workflow/"+wfID+"/runs?size=50", nil, &page)
	return page.Content, err
}

func activeRun(status string) bool {
	return status == "RUNNING" || status == "PENDING" || status == "IN_PROGRESS"
}

func fetchGraph(ctx *Ctx, wf map[string]any) (*wfGraph, error) {
	path := "/api/v1/workflow/" + str(wf, "id")
	var agents, edges []map[string]any
	if err := ctx.C.JSON("GET", path+"/agents", nil, &agents); err != nil {
		return nil, err
	}
	if str(wf, "agentPattern") == "GRAPH" {
		if err := ctx.C.JSON("GET", path+"/edges", nil, &edges); err != nil {
			return nil, err
		}
	}
	return buildGraph(wf, agents, edges), nil
}

func graphViewer(ctx *Ctx, wf map[string]any) *ViewerScreen {
	return newViewer("Graph", func() (any, error) { return fetchGraph(ctx, wf) },
		func(data any, w int) string { return data.(*wfGraph).render(w, 1<<20) })
}

// runsList shows a workflow's graph with its run history underneath.
func runsList(ctx *Ctx, wf *Row) *ListScreen {
	wfID, wfName, wfData := wf.ID, ansiStrip(wf.Cells[0]), wf.Data
	// Written by the loader goroutine, read by View.
	type graphState struct {
		g   *wfGraph
		err error
		at  time.Time
	}
	var graph atomic.Pointer[graphState]
	l := newList(wfName, []Column{{"STATUS", 11}, {"STARTED", 16}, {"INPUT", 0}}, func() ([]Row, error) {
		items, err := fetchRuns(ctx, wfID)
		if err != nil {
			return nil, err
		}
		// Polling reloads every few seconds; the graph rarely changes.
		if s := graph.Load(); s == nil || s.err != nil || time.Since(s.at) > 30*time.Second {
			g, err := fetchGraph(ctx, wfData)
			graph.Store(&graphState{g, err, time.Now()})
		}
		rows := make([]Row, 0, len(items))
		for _, r := range items {
			input := strings.ReplaceAll(str(r, "userInput"), "\n", " ")
			rows = append(rows, Row{ID: str(r, "id"), Data: r, Cells: []string{
				statusStyle(str(r, "status")), shortTime(str(r, "startedAt")), input}})
		}
		return rows, nil
	})
	l.empty = "This workflow hasn't run yet."
	l.header = func(_ []Row, w, h int) string {
		s := graph.Load()
		room := min(h-9, h*3/5) // keep the run history usable
		if s == nil || room < 3 {
			return ""
		}
		if s.err != nil {
			return stDim.Render("Couldn't load the graph: "+s.err.Error()) + "\n"
		}
		return s.g.render(w, room) + "\n"
	}
	l.poll = func(rows []Row) bool {
		for _, r := range rows {
			if activeRun(str(r.Data, "status")) {
				return true
			}
		}
		return false
	}
	l.interval = 3 * time.Second
	l.enter = func(_ *ListScreen, r *Row) tea.Cmd { return push(runLogs(ctx, wfID, r)) }
	isActive := func(r *Row) bool { return activeRun(str(r.Data, "status")) }
	l.actions = []Action{
		{Key: "v", Desc: "full graph", Run: func(*ListScreen, *Row) tea.Cmd { return push(graphViewer(ctx, wfData)) }},
		{Key: "s", Desc: "stop", NeedsRow: true, When: isActive, Run: func(l *ListScreen, r *Row) tea.Cmd {
			return confirm("Stop this run?", actThenReload(l, "Run stopped.", func() error {
				return ctx.C.JSON("POST", "/api/v1/workflow/runs/"+r.ID+"/stop", nil, nil)
			}))
		}},
		{Key: "d", Desc: "delete", NeedsRow: true, Run: func(l *ListScreen, r *Row) tea.Cmd {
			return confirm("Delete this run and its logs?", actThenReload(l, "Run deleted.", func() error {
				return ctx.C.JSON("DELETE", "/api/v1/workflow/runs/"+r.ID, nil, nil)
			}))
		}},
	}
	return l
}

type runLogData struct {
	logs   []map[string]any
	status string
}

func runLogs(ctx *Ctx, wfID string, r *Row) *ViewerScreen {
	runID := r.ID
	status := str(r.Data, "status")
	v := newViewer("Run "+shortTime(str(r.Data, "startedAt")), func() (any, error) {
		var logs []map[string]any
		if err := ctx.C.JSON("GET", "/api/v1/workflow/runs/"+runID+"/logs", nil, &logs); err != nil {
			return nil, err
		}
		d := runLogData{logs: logs, status: status}
		// Refresh the run's status so polling stops when it finishes.
		if wfID != "" && activeRun(status) {
			if runs, err := fetchRuns(ctx, wfID); err == nil {
				for _, run := range runs {
					if str(run, "id") == runID {
						status = str(run, "status")
						d.status = status
					}
				}
			}
		}
		return d, nil
	}, func(data any, w int) string {
		d := data.(runLogData)
		var b strings.Builder
		b.WriteString(stBold.Render("Status: ") + statusStyle(d.status) + "\n")
		if in := str(r.Data, "userInput"); in != "" {
			b.WriteString(stBold.Render("Input: ") + in + "\n")
		}
		b.WriteString("\n")
		if len(d.logs) == 0 {
			b.WriteString(stDim.Render("No logs yet."))
		}
		for _, l := range d.logs {
			ts := shortTime(str(l, "createdAt"))
			kind := str(l, "logType")
			kindS := stDim.Render(kind)
			switch kind {
			case "ERROR":
				kindS = stRed.Render(kind)
			case "TOOL_CALL", "DELEGATION":
				kindS = stKey.Render(kind)
			case "TOOL_RESULT", "LLM_RESPONSE":
				kindS = stGreen.Render(kind)
			}
			agent := ""
			if a := str(l, "agentName"); a != "" {
				agent = stYellow.Render("[" + a + "] ")
			}
			content := str(l, "content")
			if strings.HasPrefix(strings.TrimSpace(content), "{") {
				var pretty any
				if json.Unmarshal([]byte(content), &pretty) == nil {
					if out, err := json.MarshalIndent(pretty, "", "  "); err == nil {
						content = string(out)
					}
				}
			}
			fmt.Fprintf(&b, "%s %s%s\n%s\n\n", stDim.Render(ts), agent, kindS, content)
		}
		return b.String()
	})
	v.follow = true
	v.poll = func(data any) bool { return activeRun(data.(runLogData).status) }
	return v
}
