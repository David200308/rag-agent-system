package tui

import (
	"errors"
	"strings"

	tea "github.com/charmbracelet/bubbletea"
)

// ErrCancelled is returned when the user leaves a picker without choosing.
var ErrCancelled = errors.New("cancelled")

type pickerModel struct {
	list   *ListScreen
	chosen *Row
	quit   bool
	w      int
}

func (p *pickerModel) Init() tea.Cmd { return nil }

func (p *pickerModel) Update(msg tea.Msg) (tea.Model, tea.Cmd) {
	switch msg := msg.(type) {
	case tea.WindowSizeMsg:
		p.w = msg.Width
	case tea.KeyMsg:
		switch msg.String() {
		case "ctrl+c":
			p.quit = true
			return p, tea.Quit
		case "q", "esc":
			if !p.list.filtering {
				p.quit = true
				return p, tea.Quit
			}
		case "enter":
			if !p.list.filtering {
				if r := p.list.Selected(); r != nil {
					c := *r
					p.chosen = &c
				}
				return p, tea.Quit
			}
		}
		_, cmd := p.list.Update(msg)
		return p, cmd
	}
	return p, nil
}

func (p *pickerModel) View() string {
	if p.quit || p.chosen != nil {
		return ""
	}
	w := p.w
	if w == 0 {
		w = 100
	}
	h := min(len(p.list.view)+2, 14)
	keys := stKey.Render("↑/↓") + stDim.Render(" move  ") + stKey.Render("enter") + stDim.Render(" choose  ") +
		stKey.Render("/") + stDim.Render(" filter  ") + stKey.Render("esc") + stDim.Render(" cancel")
	return stTitle.Render(p.list.title) + "\n" + p.list.View(w, h) + "\n" + keys + "\n"
}

// Pick shows an inline arrow-key list and returns the chosen row's index.
func Pick(title string, cols []Column, rows []Row) (int, error) {
	l := newList(title, cols, nil)
	for i := range rows {
		rows[i].Data = map[string]any{"_i": float64(i)}
	}
	l.rows, l.loaded = rows, true
	l.applyFilter()
	m := &pickerModel{list: l}
	if _, err := tea.NewProgram(m).Run(); err != nil {
		return -1, err
	}
	if m.chosen == nil {
		return -1, ErrCancelled
	}
	return int(m.chosen.Data["_i"].(float64)), nil
}

// Cells builds plain row cells (helper for callers outside this package).
func Cells(cells ...string) Row { return Row{Cells: cells} }

// Bold styles s for a picker cell.
func Bold(s string) string { return stBold.Render(s) }

// Dim styles s for a picker cell.
func Dim(s string) string { return stDim.Render(strings.TrimSpace(s)) }
