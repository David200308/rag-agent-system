package tui

import (
	"fmt"
	"sort"
	"strings"

	"github.com/charmbracelet/lipgloss"
)

// ── Model ─────────────────────────────────────────────────────────────────────

type graphNode struct {
	id   string
	name string
	kind string // AGENT, CONDITION or END
	main bool
}

type graphEdge struct {
	from, to int // indexes into wfGraph.nodes
	label    string
}

type wfGraph struct {
	caption string
	nodes   []graphNode
	edges   []graphEdge
}

// buildGraph derives the same connections the web canvas draws: explicit edges
// for GRAPH, MAIN → each SUB for ORCHESTRATOR, and a chain for sequential teams.
// agents must be in orderIndex order, as the API returns them.
func buildGraph(wf map[string]any, agents, edges []map[string]any) *wfGraph {
	pattern, mode := str(wf, "agentPattern"), str(wf, "teamExecMode")
	g := &wfGraph{caption: pattern}
	if pattern == "TEAM" && mode != "" {
		g.caption += " · " + mode
	}
	index := map[string]int{}
	mainIdx := -1
	for i, a := range agents {
		n := graphNode{id: valStr(a["id"]), name: strings.Join(strings.Fields(str(a, "name")), " "), kind: "AGENT"}
		if pattern == "GRAPH" && str(a, "nodeKind") != "" {
			n.kind = str(a, "nodeKind")
		}
		if n.name == "" {
			n.name = "(unnamed)"
		}
		if pattern == "ORCHESTRATOR" && str(a, "role") == "MAIN" && mainIdx < 0 {
			mainIdx, n.main = i, true
		}
		index[n.id] = i
		g.nodes = append(g.nodes, n)
	}
	switch {
	case pattern == "GRAPH":
		seen := map[[2]int]int{}
		for _, e := range edges {
			from, ok1 := index[valStr(e["sourceNodeId"])]
			to, ok2 := index[valStr(e["targetNodeId"])]
			if !ok1 || !ok2 {
				continue
			}
			label := strings.Join(strings.Fields(str(e, "branchLabel")), " ")
			if i, dup := seen[[2]int{from, to}]; dup {
				g.edges[i].label = joinLabels(g.edges[i].label, label)
				continue
			}
			seen[[2]int{from, to}] = len(g.edges)
			g.edges = append(g.edges, graphEdge{from, to, label})
		}
	case pattern == "ORCHESTRATOR" && mainIdx >= 0:
		for i, a := range agents {
			if str(a, "role") == "SUB" {
				g.edges = append(g.edges, graphEdge{from: mainIdx, to: i})
			}
		}
	case pattern == "TEAM" && mode == "SEQUENTIAL":
		for i := 1; i < len(g.nodes); i++ {
			g.edges = append(g.edges, graphEdge{from: i - 1, to: i})
		}
	}
	return g
}

func joinLabels(a, b string) string {
	if a == "" || b == "" || a == b {
		return a + strings.TrimPrefix(b, a)
	}
	return a + "/" + b
}

// ── Rendering ─────────────────────────────────────────────────────────────────

// render draws the graph left to right within w×h cells. It tries roomy boxes
// first, then tighter ones, and finally falls back to a list of connections.
func (g *wfGraph) render(w, h int) string {
	unit := "nodes"
	if len(g.nodes) == 1 {
		unit = "node"
	}
	head := stTitle.Render("Graph") + stDim.Render(fmt.Sprintf("  %s · %d %s", g.caption, len(g.nodes), unit))
	if len(g.nodes) == 0 {
		return head + "\n" + stDim.Render("  No agents yet.")
	}
	for _, o := range []struct {
		name  int
		boxed bool
	}{{26, true}, {16, true}, {26, false}, {16, false}, {10, false}} {
		out, bw, bh := g.draw(w, o.name, o.boxed)
		if bw <= w && bh+1 <= h {
			return head + "\n" + out
		}
	}
	lines := g.list(w)
	if room := h - 1; len(lines) > room {
		keep := max(room-1, 0)
		lines = append(lines[:keep:keep], stDim.Render(fmt.Sprintf("  … %d more", len(lines)-keep)))
	}
	return head + "\n" + strings.Join(lines, "\n")
}

func (g *wfGraph) list(w int) []string {
	var out []string
	linked := map[int]bool{}
	for _, e := range g.edges {
		linked[e.from], linked[e.to] = true, true
		out = append(out, fit(g.edgeText(e), w))
	}
	for i, n := range g.nodes {
		if !linked[i] {
			out = append(out, fit("  "+nodeLabel(n), w))
		}
	}
	return out
}

func (g *wfGraph) edgeText(e graphEdge) string {
	s := "  " + g.nodes[e.from].name + stDim.Render(" → ") + g.nodes[e.to].name
	if e.label != "" {
		s += stYellow.Render("  [" + e.label + "]")
	}
	return s
}

func nodeLabel(n graphNode) string {
	switch {
	case n.kind == "CONDITION":
		return "◇ " + n.name
	case n.kind == "END":
		return "■ " + n.name
	case n.main:
		return "★ " + n.name
	}
	return n.name
}

func nodeStyle(n graphNode) lipgloss.Style {
	switch {
	case n.kind == "CONDITION":
		return stYellow
	case n.kind == "END":
		return stGreen
	case n.main:
		return stKey
	}
	return lipgloss.NewStyle()
}

// slot is one item in a layer: a real node, or (node < 0) a lane that carries a
// long edge past the layer.
type slot struct {
	node  int
	layer int
	y     int // row its edges attach to
	order float64
}

type link struct {
	from, to int // slot indexes
	label    string
}

// draw lays the graph out and returns it with its size.
func (g *wfGraph) draw(maxW, nameW int, boxed bool) (string, int, int) {
	rank, back := g.layers()

	linked := make([]bool, len(g.nodes))
	var slots []slot
	var links []link
	slotOf := map[int]int{}
	slotFor := func(n int) int {
		linked[n] = true
		if s, ok := slotOf[n]; ok {
			return s
		}
		slotOf[n] = len(slots)
		slots = append(slots, slot{node: n, layer: rank[n]})
		return slotOf[n]
	}
	var notes []string
	for i, e := range g.edges {
		if back[i] {
			notes = append(notes, stDim.Render("  ↺ loop:")+g.edgeText(e)[1:])
			if e.from != e.to {
				slotFor(e.from)
				slotFor(e.to)
			}
			continue
		}
		prev, label := slotFor(e.from), e.label
		to := slotFor(e.to)
		for l := rank[e.from] + 1; l < rank[e.to]; l++ {
			slots = append(slots, slot{node: -1, layer: l})
			links = append(links, link{prev, len(slots) - 1, label})
			prev, label = len(slots)-1, ""
		}
		links = append(links, link{prev, to, label})
	}

	c := &canvas{}
	ambiguous := g.drawLayers(c, slots, links, nameW, boxed)

	// Nodes without connections (e.g. a parallel team) flow side by side.
	x, y := 0, c.h
	boxH := 1
	if boxed {
		boxH = 3
	}
	for i, n := range g.nodes {
		if linked[i] {
			continue
		}
		bw := boxWidth(n, nameW)
		if x > 0 && x+bw > maxW-2 {
			x, y = 0, y+boxH
		}
		c.box(x, y, bw, n, boxed)
		x += bw + 2
	}

	if ambiguous {
		for i, e := range g.edges {
			if !back[i] {
				notes = append(notes, g.edgeText(e))
			}
		}
	}
	lines := c.lines()
	for _, n := range notes {
		lines = append(lines, fit(n, maxW))
	}
	width := 0
	for i := range lines {
		lines[i] = "  " + lines[i]
		if i < c.h {
			width = max(width, lipgloss.Width(lines[i]))
		}
	}
	for i := c.h; i < len(lines); i++ {
		lines[i] = fit(lines[i][2:], maxW)
	}
	return strings.Join(lines, "\n"), width, len(lines)
}

// layers ranks nodes by their longest path from a start node, and marks the
// edges that close a loop, which are left out of the layout.
func (g *wfGraph) layers() (rank []int, back []bool) {
	n := len(g.nodes)
	rank, back = make([]int, n), make([]bool, len(g.edges))
	out, indeg := make([][]int, n), make([]int, n)
	for i, e := range g.edges {
		out[e.from] = append(out[e.from], i)
		if e.from != e.to {
			indeg[e.to]++
		}
	}
	state := make([]int, n) // 0 new, 1 on the current path, 2 done
	var post []int
	var visit func(int)
	visit = func(v int) {
		state[v] = 1
		for _, i := range out[v] {
			switch t := g.edges[i].to; state[t] {
			case 0:
				visit(t)
			case 1:
				back[i] = true
			}
		}
		state[v] = 2
		post = append(post, v)
	}
	for _, startsOnly := range []bool{true, false} {
		for v := 0; v < n; v++ {
			if state[v] == 0 && (indeg[v] == 0 || !startsOnly) {
				visit(v)
			}
		}
	}
	for k := len(post) - 1; k >= 0; k-- {
		for _, i := range out[post[k]] {
			if !back[i] {
				t := g.edges[i].to
				rank[t] = max(rank[t], rank[post[k]]+1)
			}
		}
	}
	return rank, back
}

// drawLayers places the slots in columns and routes the links between them. It
// reports whether unrelated links had to share a line, making the picture
// ambiguous on its own.
func (g *wfGraph) drawLayers(c *canvas, slots []slot, links []link, nameW int, boxed bool) bool {
	if len(slots) == 0 {
		return false
	}
	nLayers := 0
	for _, s := range slots {
		nLayers = max(nLayers, s.layer+1)
	}
	cols := make([][]int, nLayers)
	for i, s := range slots {
		cols[s.layer] = append(cols[s.layer], i)
	}
	// Put each slot near its neighbours so links cross less.
	renumber := func(col []int) {
		for pos, s := range col {
			slots[s].order = float64(pos) - float64(len(col)-1)/2
		}
	}
	for _, col := range cols {
		renumber(col)
	}
	sweep := func(col []int, forward bool) {
		key := map[int]float64{}
		for _, s := range col {
			sum, cnt := 0.0, 0
			for _, l := range links {
				if forward && l.to == s {
					sum, cnt = sum+slots[l.from].order, cnt+1
				} else if !forward && l.from == s {
					sum, cnt = sum+slots[l.to].order, cnt+1
				}
			}
			key[s] = slots[s].order
			if cnt > 0 {
				key[s] = sum / float64(cnt)
			}
		}
		sort.SliceStable(col, func(a, b int) bool { return key[col[a]] < key[col[b]] })
		renumber(col)
	}
	for pass := 0; pass < 4; pass++ {
		for l := 1; l < nLayers; l++ {
			sweep(cols[l], true)
		}
		for l := nLayers - 2; l >= 0; l-- {
			sweep(cols[l], false)
		}
	}

	heightOf := func(s int) int {
		if boxed && slots[s].node >= 0 {
			return 3
		}
		return 1
	}
	total := 0
	colH := make([]int, nLayers)
	for l, col := range cols {
		for _, s := range col {
			colH[l] += heightOf(s)
		}
		total = max(total, colH[l])
	}
	for l, col := range cols {
		y := (total - colH[l]) / 2
		for _, s := range col {
			slots[s].y = y + heightOf(s)/2
			y += heightOf(s)
		}
	}

	ambiguous := false
	x := 0
	for l, col := range cols {
		colW := 1
		for _, s := range col {
			if n := slots[s].node; n >= 0 {
				colW = max(colW, boxWidth(g.nodes[n], nameW))
			}
		}
		for _, s := range col {
			if n := slots[s].node; n >= 0 {
				c.box(x, slots[s].y-heightOf(s)/2, colW, g.nodes[n], boxed)
			} else {
				c.hline(x, x+colW-1, slots[s].y, s)
			}
		}
		x += colW
		if l == nLayers-1 {
			break
		}

		// Each bending source gets its own vertical track in the gap.
		var down, up []int
		labels := map[int]string{}
		into := map[int]int{}
		labelW := 0
		for _, s := range col {
			bends, below := false, 0
			for _, k := range links {
				if k.from != s {
					continue
				}
				if d := slots[k.to].y - slots[s].y; d != 0 {
					bends = true
					below += d
				}
				into[k.to]++
				labels[k.to] = joinLabels(labels[k.to], k.label)
			}
			if bends && below >= 0 {
				down = append([]int{s}, down...)
			} else if bends {
				up = append(up, s)
			}
		}
		for t, lb := range labels {
			if lb == "" {
				continue
			}
			if into[t] > 1 {
				ambiguous = true // can't tell whose label it is
			}
			labels[t] = strings.TrimRight(fit(lb, min(lipgloss.Width(lb), 14)), " ")
			labelW = max(labelW, lipgloss.Width(labels[t])+1)
		}
		track := map[int]int{}
		for _, s := range append(down, up...) {
			track[s] = x + 1 + len(track)
		}
		labelX := x + 1 + len(track)
		arrowX := labelX + labelW + 1
		for _, k := range links {
			if slots[k.from].layer != l {
				continue
			}
			y0, y1 := slots[k.from].y, slots[k.to].y
			end := arrowX
			if y0 == y1 {
				c.hline(x-1, end, y0, k.from)
				c.trim(x-1, y0)
			} else {
				c.bend(x, track[k.from], end, y0, y1, k.from)
			}
			if slots[k.to].node >= 0 {
				c.text(arrowX, y1, "▶", stDim)
			}
			if lb := labels[k.to]; lb != "" {
				c.text(labelX, y1, lb, stYellow)
			}
			// Do two links with different ends run along the same row here?
			for _, o := range links {
				if slots[o.from].layer != l || o.from == k.from || o.to == k.to || slots[o.from].y != y1 {
					continue
				}
				if oy := slots[o.to].y; oy == y1 || track[o.from] > track[k.from] {
					ambiguous = true
				}
			}
		}
		x = arrowX + 1
	}
	return ambiguous
}

func boxWidth(n graphNode, nameW int) int { return min(lipgloss.Width(nodeLabel(n)), nameW) + 4 }

// ── Canvas ────────────────────────────────────────────────────────────────────

const (
	dirU = 1 << iota
	dirD
	dirL
	dirR
)

var lineRunes = map[int]string{
	dirU: "│", dirD: "│", dirU | dirD: "│",
	dirL: "─", dirR: "─", dirL | dirR: "─",
	dirD | dirR: "╭", dirD | dirL: "╮", dirU | dirR: "╰", dirU | dirL: "╯",
	dirU | dirD | dirR: "├", dirU | dirD | dirL: "┤",
	dirD | dirL | dirR: "┬", dirU | dirL | dirR: "┴",
	dirU | dirD | dirL | dirR: "┼",
}

type point struct{ x, y int }

type textCell struct {
	s     string // already styled
	width int
}

// canvas holds text runs plus line segments, kept per source so that lines
// which merely cross aren't drawn as a junction.
type canvas struct {
	h, w  int
	texts map[point]textCell
	segs  map[point]map[int]int
}

func (c *canvas) grow(x, y int) { c.w, c.h = max(c.w, x+1), max(c.h, y+1) }

func (c *canvas) text(x, y int, s string, st lipgloss.Style) {
	if c.texts == nil {
		c.texts = map[point]textCell{}
	}
	w := lipgloss.Width(s)
	c.texts[point{x, y}] = textCell{st.Render(s), w}
	c.grow(x+w-1, y)
}

func (c *canvas) seg(x, y, dirs, src int) {
	if c.segs == nil {
		c.segs = map[point]map[int]int{}
	}
	p := point{x, y}
	if c.segs[p] == nil {
		c.segs[p] = map[int]int{}
	}
	c.segs[p][src] |= dirs
	c.grow(x, y)
}

// trim drops line pieces at a cell that belongs to the column on the left.
func (c *canvas) trim(x, y int) {
	if _, isText := c.texts[point{x, y}]; isText {
		delete(c.segs, point{x, y})
	}
}

func (c *canvas) hline(x0, x1, y, src int) {
	for x := x0; x <= x1; x++ {
		c.seg(x, y, dirL|dirR, src)
	}
}

// bend runs from (x0,y0) right to column tx, vertically to y1, then right to x1.
func (c *canvas) bend(x0, tx, x1, y0, y1, src int) {
	c.hline(x0, tx-1, y0, src)
	away, toward, step := dirD, dirU, 1
	if y1 < y0 {
		away, toward, step = dirU, dirD, -1
	}
	c.seg(tx, y0, dirL|away, src)
	for y := y0 + step; y != y1; y += step {
		c.seg(tx, y, dirU|dirD, src)
	}
	c.seg(tx, y1, toward|dirR, src)
	c.hline(tx+1, x1, y1, src)
}

func (c *canvas) box(x, y, w int, n graphNode, boxed bool) {
	st := nodeStyle(n)
	label := fit(nodeLabel(n), w-4)
	if !boxed {
		c.text(x, y, "[ "+label+" ]", st)
		return
	}
	bar := strings.Repeat("─", w-2)
	c.text(x, y, "╭"+bar+"╮", st)
	c.text(x, y+1, "│ "+label+" │", st)
	c.text(x, y+2, "╰"+bar+"╯", st)
}

func (c *canvas) lines() []string {
	out := make([]string, c.h)
	for y := range out {
		var b strings.Builder
		blank := 0
		for x := 0; x < c.w; {
			s, w := "", 1
			if t, ok := c.texts[point{x, y}]; ok {
				s, w = t.s, t.width
			} else if m := c.segs[point{x, y}]; m != nil {
				s = stDim.Render(lineGlyph(m))
			}
			if s == "" {
				blank++
			} else {
				b.WriteString(strings.Repeat(" ", blank) + s)
				blank = 0
			}
			x += max(w, 1)
		}
		out[y] = b.String()
	}
	return out
}

func lineGlyph(bySrc map[int]int) string {
	all, vertical, horizontal := 0, false, false
	plain := true
	for _, d := range bySrc {
		all |= d
		switch d {
		case dirU | dirD:
			vertical = true
		case dirL | dirR:
			horizontal = true
		default:
			plain = false
		}
	}
	if plain && vertical && horizontal {
		return "│" // two unrelated lines crossing, not a junction
	}
	return lineRunes[all]
}
