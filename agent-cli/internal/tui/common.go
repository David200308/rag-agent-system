package tui

import (
	"fmt"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"
	"github.com/charmbracelet/x/ansi"

	"agent-cli/internal/client"
	"agent-cli/internal/config"
	"agent-cli/internal/termimg"
)

// Ctx is shared by every screen.
type Ctx struct {
	C        *client.Client
	Cfg      *config.Config
	Proto    termimg.Protocol
	Dark     bool
	tmpDir   string
	inflight int
}

// TempDir returns a private (0700) folder for downloaded files, removed on exit.
func (x *Ctx) TempDir() (string, error) {
	if x.tmpDir != "" {
		return x.tmpDir, nil
	}
	d, err := os.MkdirTemp("", "agent-cli-*")
	if err != nil {
		return "", err
	}
	x.tmpDir = d
	return d, nil
}

// Screen is one page of the UI. Screens are stacked per tab.
type Screen interface {
	ID() int
	Title() string
	Init() tea.Cmd
	Update(msg tea.Msg) (Screen, tea.Cmd)
	View(w, h int) string
	Keys() []Key
	// Capturing is true while a text field has focus, so the root
	// doesn't treat typed characters as shortcuts.
	Capturing() bool
}

// Key is one entry in the bottom help bar.
type Key struct{ K, Desc string }

var screenSeq atomic.Int64

type base struct{ id int }

func newBase() base            { return base{id: int(screenSeq.Add(1))} }
func (b base) ID() int         { return b.id }
func (b base) Capturing() bool { return false }

// ── Messages ──────────────────────────────────────────────────────────────────

type pushMsg struct{ s Screen }
type popMsg struct{ reload bool }
type toastMsg struct {
	text string
	err  bool
}

// reloadMsg asks a screen to refetch its data (sent after a child pops with reload).
type reloadMsg struct{ to int }

// resultMsg carries an async result back to the screen that asked for it.
type resultMsg struct {
	to   int
	tag  string
	data any
	err  error
}

type busyMsg struct{}

// confirmMsg opens a modal; choices maps a key ("y", "a", …) to the command it runs.
type confirmMsg struct {
	prompt  string
	choices map[string]tea.Cmd
	hint    string
}

func push(s Screen) tea.Cmd { return func() tea.Msg { return pushMsg{s} } }
func pop(reload bool) tea.Cmd {
	return func() tea.Msg { return popMsg{reload} }
}
func toast(format string, a ...any) tea.Cmd {
	return func() tea.Msg { return toastMsg{text: fmt.Sprintf(format, a...)} }
}
func toastErr(err error) tea.Cmd {
	return func() tea.Msg { return toastMsg{text: err.Error(), err: true} }
}
func confirm(prompt string, yes tea.Cmd) tea.Cmd {
	return func() tea.Msg {
		return confirmMsg{prompt: prompt, choices: map[string]tea.Cmd{"y": yes}, hint: "y yes · any other key cancels"}
	}
}

// request runs fn off the UI thread and delivers its result to screen `to`.
func request(to int, tag string, fn func() (any, error)) tea.Cmd {
	return tea.Sequence(
		func() tea.Msg { return busyMsg{} },
		func() tea.Msg {
			data, err := fn()
			return resultMsg{to: to, tag: tag, data: data, err: err}
		},
	)
}

// ── Styles ────────────────────────────────────────────────────────────────────

var (
	accent      = lipgloss.AdaptiveColor{Light: "#5A4FCF", Dark: "#9D8CFF"}
	subtle      = lipgloss.AdaptiveColor{Light: "#8A8A8A", Dark: "#6C6C6C"}
	stTitle     = lipgloss.NewStyle().Bold(true).Foreground(accent)
	stDim       = lipgloss.NewStyle().Foreground(subtle)
	stBold      = lipgloss.NewStyle().Bold(true)
	stSel       = lipgloss.NewStyle().Bold(true).Foreground(lipgloss.Color("#FFFFFF")).Background(accent)
	stGreen     = lipgloss.NewStyle().Foreground(lipgloss.AdaptiveColor{Light: "#1A7F37", Dark: "#3FB950"})
	stRed       = lipgloss.NewStyle().Foreground(lipgloss.AdaptiveColor{Light: "#CF222E", Dark: "#F85149"})
	stYellow    = lipgloss.NewStyle().Foreground(lipgloss.AdaptiveColor{Light: "#9A6700", Dark: "#D29922"})
	stTabActive = lipgloss.NewStyle().Bold(true).Foreground(lipgloss.Color("#FFFFFF")).Background(accent).Padding(0, 1)
	stTab       = lipgloss.NewStyle().Foreground(subtle).Padding(0, 1)
	stKey       = lipgloss.NewStyle().Bold(true).Foreground(accent)
	stModal     = lipgloss.NewStyle().Border(lipgloss.RoundedBorder()).BorderForeground(accent).Padding(1, 2)
)

func statusStyle(s string) string {
	switch s {
	case "RUNNING", "PENDING", "IN_PROGRESS":
		return stYellow.Render(s)
	case "DONE", "COMPLETED", "SUCCESS", "ACTIVE":
		return stGreen.Render(s)
	case "FAILED", "ERROR":
		return stRed.Render(s)
	case "":
		return ""
	default:
		return stDim.Render(s)
	}
}

func pnl(v any) string {
	f, ok := v.(float64)
	if !ok {
		return stDim.Render("—")
	}
	s := fmt.Sprintf("%+.2f%%", f)
	switch {
	case f > 0:
		return stGreen.Render(s)
	case f < 0:
		return stRed.Render(s)
	}
	return s
}

// ── JSON helpers ──────────────────────────────────────────────────────────────

// str reads a string field. Server text can come from other users (shared
// trips), so control characters are stripped before it reaches the terminal.
func str(m map[string]any, key string) string {
	v, _ := m[key].(string)
	return sanitizeText(v)
}

func boolOf(m map[string]any, key string) bool {
	v, _ := m[key].(bool)
	return v
}

func num(v any) string {
	switch n := v.(type) {
	case nil:
		return "—"
	case float64:
		return strconv.FormatFloat(n, 'f', -1, 64)
	default:
		return fmt.Sprint(n)
	}
}

// valStr formats any JSON value for a form field (empty for null).
func valStr(v any) string {
	switch n := v.(type) {
	case nil:
		return ""
	case string:
		return sanitizeText(n)
	case float64:
		return strconv.FormatFloat(n, 'f', -1, 64)
	case bool:
		return strconv.FormatBool(n)
	case []any:
		parts := make([]string, 0, len(n))
		for _, x := range n {
			parts = append(parts, fmt.Sprint(x))
		}
		return strings.Join(parts, ", ")
	default:
		return fmt.Sprint(n)
	}
}

func orDash(s string) string {
	if s == "" {
		return "—"
	}
	return s
}

func maps(v any) []map[string]any {
	arr, _ := v.([]any)
	out := make([]map[string]any, 0, len(arr))
	for _, x := range arr {
		if m, ok := x.(map[string]any); ok {
			out = append(out, m)
		}
	}
	return out
}

func humanSize(b float64) string {
	switch {
	case b >= 1<<20:
		return fmt.Sprintf("%.1f MB", b/(1<<20))
	case b >= 1<<10:
		return fmt.Sprintf("%.1f KB", b/(1<<10))
	default:
		return fmt.Sprintf("%.0f B", b)
	}
}

// shortTime trims an ISO timestamp to "YYYY-MM-DD HH:MM".
func shortTime(s string) string {
	if len(s) >= 16 && s[10] == 'T' {
		return s[:10] + " " + s[11:16]
	}
	return s
}

func sortedKeys(m map[string]float64) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

// fit pads or truncates s (which may hold ANSI codes) to exactly w cells.
func fit(s string, w int) string {
	if w <= 0 {
		return ""
	}
	if lipgloss.Width(s) > w {
		s = ansi.Truncate(s, w, "…")
	}
	return s + strings.Repeat(" ", max(0, w-lipgloss.Width(s)))
}

// clampLines cuts s to at most h lines.
func clampLines(s string, h int) string {
	lines := strings.Split(s, "\n")
	if len(lines) > h {
		lines = lines[:max(h, 0)]
	}
	return strings.Join(lines, "\n")
}

func nowYear() int { return time.Now().Year() }

func sortStrings(s []string) { sort.Strings(s) }
