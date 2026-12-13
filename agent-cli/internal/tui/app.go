package tui

import (
	"os"
	"strings"
	"time"

	"github.com/charmbracelet/bubbles/spinner"
	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"

	"agent-cli/internal/client"
	"agent-cli/internal/config"
	"agent-cli/internal/termimg"
)

type tab struct {
	name  string
	make  func(*Ctx) Screen
	stack []Screen
}

type toastState struct {
	text string
	err  bool
	at   time.Time
}

type clearToastMsg struct{ at time.Time }

type app struct {
	ctx    *Ctx
	tabs   []*tab
	active int
	w, h   int
	spin   spinner.Model
	toast  *toastState
	modal  *confirmMsg
	ready  bool
}

// Run starts the full-screen UI.
func Run(c *client.Client, cfg *config.Config) error {
	dark := darkBackground()
	// Set it explicitly: otherwise lipgloss asks the terminal (OSC 11) and can
	// block waiting for a reply, swallowing keystrokes.
	lipgloss.SetHasDarkBackground(dark)
	ctx := &Ctx{C: c, Cfg: cfg, Proto: termimg.Detect(), Dark: dark}
	sp := spinner.New()
	sp.Spinner = spinner.MiniDot
	sp.Style = lipgloss.NewStyle().Foreground(accent)
	a := &app{ctx: ctx, spin: sp, tabs: []*tab{
		{name: "Chat", make: newChatScreen},
		{name: "Conversations", make: newConversationsScreen},
		{name: "Workflows", make: newWorkflowsScreen},
		{name: "Financial", make: newFinancialScreen},
		{name: "Travel", make: newTripsScreen},
	}}
	defer func() {
		if ctx.tmpDir != "" {
			_ = os.RemoveAll(ctx.tmpDir)
		}
	}()
	_, err := tea.NewProgram(a, tea.WithAltScreen()).Run()
	return err
}

func (a *app) top() Screen {
	t := a.tabs[a.active]
	return t.stack[len(t.stack)-1]
}

func (a *app) ensureTab() tea.Cmd {
	t := a.tabs[a.active]
	if len(t.stack) == 0 {
		s := t.make(a.ctx)
		t.stack = []Screen{s}
		return s.Init()
	}
	return nil
}

func (a *app) Init() tea.Cmd {
	return tea.Batch(a.ensureTab(), a.spin.Tick)
}

// find locates a screen by id across every tab's stack.
func (a *app) find(id int) (*tab, int) {
	for _, t := range a.tabs {
		for i, s := range t.stack {
			if s.ID() == id {
				return t, i
			}
		}
	}
	return nil, -1
}

func (a *app) updateScreen(t *tab, i int, msg tea.Msg) tea.Cmd {
	s, cmd := t.stack[i].Update(msg)
	t.stack[i] = s
	return cmd
}

func (a *app) Update(msg tea.Msg) (tea.Model, tea.Cmd) {
	switch msg := msg.(type) {
	case tea.WindowSizeMsg:
		a.w, a.h, a.ready = msg.Width, msg.Height, true
		return a, nil

	case spinner.TickMsg:
		var cmd tea.Cmd
		a.spin, cmd = a.spin.Update(msg)
		return a, cmd

	case busyMsg:
		a.ctx.inflight++
		return a, nil

	case resultMsg:
		if a.ctx.inflight > 0 {
			a.ctx.inflight--
		}
		if t, i := a.find(msg.to); t != nil {
			return a, a.updateScreen(t, i, msg)
		}
		return a, nil

	case pollMsg:
		if t, i := a.find(msg.to); t != nil {
			return a, a.updateScreen(t, i, msg)
		}
		return a, nil

	case reloadMsg:
		if t, i := a.find(msg.to); t != nil {
			return a, a.updateScreen(t, i, msg)
		}
		return a, nil

	case pushMsg:
		t := a.tabs[a.active]
		t.stack = append(t.stack, msg.s)
		return a, msg.s.Init()

	case popMsg:
		t := a.tabs[a.active]
		if len(t.stack) <= 1 {
			return a, nil
		}
		t.stack = t.stack[:len(t.stack)-1]
		if msg.reload {
			to := a.top().ID()
			return a, func() tea.Msg { return reloadMsg{to: to} }
		}
		return a, nil

	case toastMsg:
		now := time.Now()
		a.toast = &toastState{text: msg.text, err: msg.err, at: now}
		return a, tea.Tick(4*time.Second, func(time.Time) tea.Msg { return clearToastMsg{now} })

	case clearToastMsg:
		if a.toast != nil && a.toast.at.Equal(msg.at) {
			a.toast = nil
		}
		return a, nil

	case confirmMsg:
		m := msg
		a.modal = &m
		return a, nil

	case tea.KeyMsg:
		if msg.String() == "ctrl+c" {
			return a, tea.Quit
		}
		if a.modal != nil {
			cmd := a.modal.choices[strings.ToLower(msg.String())]
			a.modal = nil
			return a, cmd
		}
		if !a.top().Capturing() {
			switch k := msg.String(); k {
			case "q":
				return a, tea.Quit
			case "1", "2", "3", "4", "5":
				a.active = int(k[0] - '1')
				return a, a.ensureTab()
			case "tab", "right":
				if len(a.tabs[a.active].stack) == 1 || k == "tab" {
					a.active = (a.active + 1) % len(a.tabs)
					return a, a.ensureTab()
				}
			case "shift+tab", "left":
				if len(a.tabs[a.active].stack) == 1 || k == "shift+tab" {
					a.active = (a.active + len(a.tabs) - 1) % len(a.tabs)
					return a, a.ensureTab()
				}
			case "esc", "backspace":
				if len(a.tabs[a.active].stack) > 1 {
					return a, pop(false)
				}
			}
		}
	}

	// Everything else goes to the visible screen.
	t := a.tabs[a.active]
	return a, a.updateScreen(t, len(t.stack)-1, msg)
}

func (a *app) View() string {
	if !a.ready {
		return ""
	}
	// Tabs.
	var tabs []string
	for i, t := range a.tabs {
		label := string(rune('1'+i)) + " " + t.name
		if i == a.active {
			tabs = append(tabs, stTabActive.Render(label))
		} else {
			tabs = append(tabs, stTab.Render(label))
		}
	}
	header := lipgloss.JoinHorizontal(lipgloss.Top, tabs...)
	if a.ctx.inflight > 0 {
		header += "  " + a.spin.View()
	}

	// Breadcrumb.
	t := a.tabs[a.active]
	crumbs := make([]string, 0, len(t.stack))
	for _, s := range t.stack {
		crumbs = append(crumbs, s.Title())
	}
	crumb := stTitle.Render(strings.Join(crumbs, " › "))

	// Help bar.
	s := a.top()
	var help []string
	for _, k := range s.Keys() {
		help = append(help, stKey.Render(k.K)+" "+stDim.Render(k.Desc))
	}
	if !s.Capturing() {
		if len(t.stack) > 1 {
			help = append(help, stKey.Render("esc")+" "+stDim.Render("back"))
		}
		help = append(help, stKey.Render("1-5/tab")+" "+stDim.Render("switch"), stKey.Render("q")+" "+stDim.Render("quit"))
	}
	helpLine := fit(strings.Join(help, "  "), a.w)

	status := ""
	if a.toast != nil {
		if a.toast.err {
			status = stRed.Render("✗ " + a.toast.text)
		} else {
			status = stGreen.Render("✓ " + a.toast.text)
		}
	}

	bodyH := max(a.h-5, 1)
	body := clampLines(s.View(a.w, bodyH), bodyH)
	bodyLines := strings.Count(body, "\n") + 1
	body += strings.Repeat("\n", max(0, bodyH-bodyLines))

	view := lipgloss.JoinVertical(lipgloss.Left,
		header, crumb, body, fit(status, a.w), helpLine)

	if a.modal != nil {
		box := stModal.Render(a.modal.prompt + "\n\n" + stDim.Render(a.modal.hint))
		return lipgloss.Place(a.w, a.h, lipgloss.Center, lipgloss.Center, box,
			lipgloss.WithWhitespaceChars(" "))
	}
	return view
}

// darkBackground guesses the theme without querying the terminal:
// AGENT_CLI_THEME=light|dark wins, then COLORFGBG ("fg;bg"), else dark.
func darkBackground() bool {
	switch strings.ToLower(os.Getenv("AGENT_CLI_THEME")) {
	case "light":
		return false
	case "dark":
		return true
	}
	if v := os.Getenv("COLORFGBG"); v != "" {
		parts := strings.Split(v, ";")
		switch parts[len(parts)-1] {
		case "7", "15":
			return false
		}
	}
	return true
}
