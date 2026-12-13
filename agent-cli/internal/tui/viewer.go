package tui

import (
	"strings"

	"github.com/charmbracelet/bubbles/viewport"
	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/glamour"
)

// ViewerScreen shows scrollable text. render is called with the width so
// content (e.g. markdown) can re-wrap on resize; load, if set, fetches it first.
type ViewerScreen struct {
	base
	title   string
	load    func() (any, error)
	render  func(data any, w int) string
	actions []Action
	poll    func(data any) bool

	data    any
	loaded  bool
	err     error
	vp      viewport.Model
	lastW   int
	follow  bool // stick to the bottom on reload (logs)
	polling bool
}

func newViewer(title string, load func() (any, error), render func(data any, w int) string) *ViewerScreen {
	return &ViewerScreen{base: newBase(), title: title, load: load, render: render, vp: viewport.New(80, 20)}
}

// staticViewer shows already-known content.
func staticViewer(title, content string) *ViewerScreen {
	v := newViewer(title, nil, func(any, int) string { return content })
	v.loaded = true
	return v
}

func (v *ViewerScreen) Title() string { return v.title }
func (v *ViewerScreen) Init() tea.Cmd {
	if v.load == nil {
		return nil
	}
	return v.reload()
}

func (v *ViewerScreen) reload() tea.Cmd {
	return request(v.id, "load", v.load)
}

func (v *ViewerScreen) Keys() []Key {
	keys := []Key{{"↑/↓", "scroll"}}
	for _, a := range v.actions {
		keys = append(keys, Key{a.Key, a.Desc})
	}
	if v.load != nil {
		keys = append(keys, Key{"r", "refresh"})
	}
	return keys
}

func (v *ViewerScreen) Update(msg tea.Msg) (Screen, tea.Cmd) {
	switch msg := msg.(type) {
	case resultMsg:
		if msg.tag != "load" {
			return v, nil
		}
		v.loaded, v.err = true, msg.err
		if msg.err == nil {
			atBottom := v.vp.AtBottom()
			v.data = msg.data
			v.lastW = 0 // force re-render
			v.follow = v.follow || atBottom
		}
		if v.poll != nil && msg.err == nil && v.poll(v.data) && !v.polling {
			v.polling = true
			return v, tickPoll(v.id)
		}
		return v, nil
	case pollMsg:
		v.polling = false
		return v, v.reload()
	case reloadMsg:
		return v, v.reload()
	case tea.KeyMsg:
		k := msg.String()
		if k == "r" && v.load != nil {
			return v, v.reload()
		}
		for _, a := range v.actions {
			if a.Key == k {
				return v, a.Run(nil, nil)
			}
		}
		var cmd tea.Cmd
		v.vp, cmd = v.vp.Update(msg)
		return v, cmd
	}
	return v, nil
}

func (v *ViewerScreen) View(w, h int) string {
	if v.err != nil {
		return stRed.Render("Couldn't load: "+v.err.Error()) + "\n" + stDim.Render("Press r to retry.")
	}
	if !v.loaded {
		return stDim.Render("Loading…")
	}
	v.vp.Width, v.vp.Height = w, h
	if v.lastW != w {
		v.lastW = w
		v.vp.SetContent(v.render(v.data, w))
		if v.follow {
			v.vp.GotoBottom()
			v.follow = false
		}
	}
	return v.vp.View()
}

// markdown renders md for the terminal, falling back to plain text.
func markdown(md string, w int, dark bool) string {
	style := "light"
	if dark {
		style = "dark"
	}
	r, err := glamour.NewTermRenderer(glamour.WithStandardStyle(style), glamour.WithWordWrap(max(w-4, 20)))
	if err != nil {
		return md
	}
	out, err := r.Render(md)
	if err != nil {
		return md
	}
	return strings.Trim(out, "\n")
}
