package tui

import (
	"strings"
	"time"

	"github.com/charmbracelet/bubbles/textinput"
	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/x/ansi"
)

// Column is one table column; Width 0 means "share the remaining space".
type Column struct {
	Title string
	Width int
}

// Row is one selectable line. ID and Data stay hidden from the user.
type Row struct {
	ID    string
	Cells []string
	Data  map[string]any
}

// Action is a key bound to the selected row (Row is nil when the list is empty).
type Action struct {
	Key, Desc string
	Run       func(l *ListScreen, r *Row) tea.Cmd
	// NeedsRow hides the action when nothing is selected.
	NeedsRow bool
	// When, if set, decides per-row whether the action applies.
	When func(r *Row) bool
}

type pollMsg struct{ to int }

// ListScreen is a generic, filterable table with keyboard actions.
type ListScreen struct {
	base
	title   string
	cols    []Column
	load    func() ([]Row, error)
	enter   func(l *ListScreen, r *Row) tea.Cmd
	actions []Action
	footer  func(rows []Row) string
	// header, if set, is drawn above the table; it gets the width and the
	// height available, and may return "" when there isn't room.
	header func(rows []Row, w, h int) string
	empty  string
	// poll, if set, reloads every interval while it returns true.
	poll     func(rows []Row) bool
	interval time.Duration

	rows      []Row
	view      []int
	cursor    int
	offset    int
	loading   bool
	loaded    bool
	err       error
	filtering bool
	filter    textinput.Model
	polling   bool
}

func newList(title string, cols []Column, load func() ([]Row, error)) *ListScreen {
	ti := textinput.New()
	ti.Prompt = "/ "
	ti.Placeholder = "type to filter"
	return &ListScreen{base: newBase(), title: title, cols: cols, load: load, filter: ti, empty: "Nothing here yet."}
}

func (l *ListScreen) Title() string   { return l.title }
func (l *ListScreen) Capturing() bool { return l.filtering }
func (l *ListScreen) Init() tea.Cmd   { return l.reload() }
func (l *ListScreen) Selected() *Row {
	if l.cursor < 0 || l.cursor >= len(l.view) {
		return nil
	}
	return &l.rows[l.view[l.cursor]]
}

func (l *ListScreen) reload() tea.Cmd {
	l.loading = true
	return request(l.id, "load", func() (any, error) { return l.load() })
}

func (l *ListScreen) applyFilter() {
	q := strings.ToLower(strings.TrimSpace(l.filter.Value()))
	l.view = l.view[:0]
	for i, r := range l.rows {
		if q == "" || strings.Contains(strings.ToLower(ansi.Strip(strings.Join(r.Cells, " "))), q) {
			l.view = append(l.view, i)
		}
	}
	if l.cursor >= len(l.view) {
		l.cursor = max(len(l.view)-1, 0)
	}
}

func (l *ListScreen) Keys() []Key {
	if l.filtering {
		return []Key{{"enter", "keep filter"}, {"esc", "clear filter"}}
	}
	keys := []Key{{"↑/↓", "move"}}
	r := l.Selected()
	if l.enter != nil && r != nil {
		keys = append(keys, Key{"enter", "open"})
	}
	for _, a := range l.actions {
		if (a.NeedsRow && r == nil) || (a.When != nil && (r == nil || !a.When(r))) {
			continue
		}
		keys = append(keys, Key{a.Key, a.Desc})
	}
	return append(keys, Key{"/", "filter"}, Key{"r", "refresh"})
}

func (l *ListScreen) Update(msg tea.Msg) (Screen, tea.Cmd) {
	switch msg := msg.(type) {
	case resultMsg:
		if msg.tag == "act" {
			if msg.err != nil {
				return l, toastErr(msg.err)
			}
			if next, ok := msg.data.(tea.Cmd); ok {
				return l, next
			}
			text, _ := msg.data.(string)
			return l, tea.Batch(toast("%s", text), l.reload())
		}
		if msg.tag != "load" {
			return l, nil
		}
		l.loading, l.loaded = false, true
		l.err = msg.err
		if msg.err == nil {
			l.rows, _ = msg.data.([]Row)
			l.applyFilter()
		}
		if l.poll != nil && msg.err == nil && l.poll(l.rows) && !l.polling {
			l.polling = true
			id := l.id
			return l, tea.Tick(l.interval, func(time.Time) tea.Msg { return pollMsg{id} })
		}
		return l, nil
	case pollMsg:
		l.polling = false
		if msg.to == l.id {
			return l, l.reload()
		}
	case reloadMsg:
		return l, l.reload()
	case tea.KeyMsg:
		return l, l.key(msg)
	}
	return l, nil
}

func (l *ListScreen) key(msg tea.KeyMsg) tea.Cmd {
	if l.filtering {
		switch msg.String() {
		case "esc":
			l.filtering = false
			l.filter.SetValue("")
			l.filter.Blur()
			l.applyFilter()
		case "enter":
			l.filtering = false
			l.filter.Blur()
		case "up", "down":
			l.filtering = false
			l.filter.Blur()
			return l.key(msg)
		default:
			var cmd tea.Cmd
			l.filter, cmd = l.filter.Update(msg)
			l.cursor = 0
			l.applyFilter()
			return cmd
		}
		return nil
	}
	switch k := msg.String(); k {
	case "up", "k":
		if l.cursor > 0 {
			l.cursor--
		}
	case "down", "j":
		if l.cursor < len(l.view)-1 {
			l.cursor++
		}
	case "pgup":
		l.cursor = max(l.cursor-10, 0)
	case "pgdown":
		l.cursor = max(min(l.cursor+10, len(l.view)-1), 0)
	case "home", "g":
		l.cursor = 0
	case "end", "G":
		l.cursor = max(len(l.view)-1, 0)
	case "/":
		l.filtering = true
		return l.filter.Focus()
	case "r":
		return l.reload()
	case "enter":
		if r := l.Selected(); r != nil && l.enter != nil {
			return l.enter(l, r)
		}
	default:
		r := l.Selected()
		for _, a := range l.actions {
			if a.Key != k || (a.NeedsRow && r == nil) || (a.When != nil && (r == nil || !a.When(r))) {
				continue
			}
			return a.Run(l, r)
		}
	}
	return nil
}

func (l *ListScreen) View(w, h int) string {
	var b strings.Builder
	if l.filtering || l.filter.Value() != "" {
		b.WriteString(l.filter.View() + "\n")
		h--
	}
	switch {
	case l.err != nil:
		return b.String() + stRed.Render("Couldn't load: "+l.err.Error()) + "\n" + stDim.Render("Press r to retry.")
	case !l.loaded:
		return b.String() + stDim.Render("Loading…")
	}

	if l.header != nil {
		if hd := l.header(l.rows, w, h); hd != "" {
			b.WriteString(hd + "\n")
			h -= strings.Count(hd, "\n") + 1
		}
	}
	if len(l.rows) == 0 {
		return b.String() + stDim.Render(l.empty)
	}

	// Column widths: fixed ones first, flexible ones share the rest (capped,
	// so on a wide window the columns stay together instead of spreading out).
	widths := make([]int, len(l.cols))
	fixed, flex := 2, 0
	for i, c := range l.cols {
		if c.Width > 0 {
			widths[i] = c.Width
			fixed += c.Width + 2
		} else {
			flex++
		}
	}
	if flex > 0 {
		each := min(max((w-fixed)/flex-2, 8), 40)
		for i, c := range l.cols {
			if c.Width == 0 {
				widths[i] = each
			}
		}
	}
	line := func(cells []string) string {
		parts := make([]string, len(cells))
		for i := range cells {
			if i < len(widths) {
				parts[i] = fit(cells[i], widths[i])
			}
		}
		return strings.Join(parts, "  ")
	}
	heads := make([]string, len(l.cols))
	for i, c := range l.cols {
		heads[i] = c.Title
	}
	b.WriteString("  " + stBold.Render(line(heads)) + "\n")

	footer := ""
	if l.footer != nil {
		footer = l.footer(l.rows)
	}
	visible := h - 1
	if footer != "" {
		visible -= 2
	}
	visible = max(visible, 1)
	if l.cursor < l.offset {
		l.offset = l.cursor
	}
	if l.cursor >= l.offset+visible {
		l.offset = l.cursor - visible + 1
	}
	for i := l.offset; i < len(l.view) && i < l.offset+visible; i++ {
		r := l.rows[l.view[i]]
		if i == l.cursor {
			plain := make([]string, len(r.Cells))
			for j, c := range r.Cells {
				plain[j] = ansi.Strip(c)
			}
			b.WriteString(stSel.Render("▸ "+line(plain)) + "\n")
		} else {
			b.WriteString("  " + line(r.Cells) + "\n")
		}
	}
	if len(l.view) == 0 {
		b.WriteString(stDim.Render("  No matches.") + "\n")
	}
	if footer != "" {
		b.WriteString("\n" + footer)
	}
	return strings.TrimRight(b.String(), "\n")
}

// menuRow builds a simple one-column row used by section menus.
func menuRow(id, label, hint string) Row {
	return Row{ID: id, Cells: []string{label, stDim.Render(hint)}}
}

// actThenReload runs fn in the background, then shows okText and reloads l.
func actThenReload(l *ListScreen, okText string, fn func() error) tea.Cmd {
	return request(l.id, "act", func() (any, error) { return okText, fn() })
}

func ansiStrip(s string) string { return ansi.Strip(s) }
