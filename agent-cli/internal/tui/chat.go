package tui

import (
	"fmt"
	"strings"
	"time"

	"github.com/charmbracelet/bubbles/textarea"
	"github.com/charmbracelet/bubbles/viewport"
	tea "github.com/charmbracelet/bubbletea"
)

func tickPoll(id int) tea.Cmd {
	return tea.Tick(3*time.Second, func(time.Time) tea.Msg { return pollMsg{id} })
}

type chatMsg struct {
	role, content string
	rendered      string
	renderedW     int
}

// ChatScreen talks to the agent. With a conversation id it continues that
// conversation (history is loaded first).
type ChatScreen struct {
	base
	ctx     *Ctx
	title   string
	convID  string
	history []chatMsg
	input   textarea.Model
	vp      viewport.Model
	waiting bool
	loading bool
	err     string
	focused bool
	lastW   int
	dirty   bool
	sentAt  time.Time
}

// newChatScreen is the Chat tab's root. Its input starts unfocused so the
// number keys and tab switch sections right away; enter or i starts typing.
func newChatScreen(ctx *Ctx) Screen {
	c := newChat(ctx, "", "New chat")
	c.focused = false
	c.input.Blur()
	return c
}

func newChat(ctx *Ctx, convID, title string) *ChatScreen {
	ta := textarea.New()
	ta.Placeholder = "Ask the agent…  (enter send · alt+enter newline · esc leave input)"
	ta.ShowLineNumbers = false
	ta.SetHeight(3)
	ta.CharLimit = 8000
	ta.KeyMap.InsertNewline.SetKeys("alt+enter", "ctrl+j")
	ta.Focus()
	return &ChatScreen{base: newBase(), ctx: ctx, convID: convID, title: title, input: ta,
		vp: viewport.New(80, 20), focused: true, loading: convID != "", dirty: true}
}

func (c *ChatScreen) Title() string   { return c.title }
func (c *ChatScreen) Capturing() bool { return c.focused }

func (c *ChatScreen) Init() tea.Cmd {
	cmds := []tea.Cmd{textarea.Blink}
	if c.convID != "" {
		id := c.convID
		cmds = append(cmds, request(c.id, "history", func() (any, error) {
			var msgs []map[string]any
			err := c.ctx.C.JSON("GET", "/api/v1/agent/conversations/"+id, nil, &msgs)
			return msgs, err
		}))
	}
	return tea.Batch(cmds...)
}

func (c *ChatScreen) Keys() []Key {
	if c.focused {
		return []Key{{"enter", "send"}, {"alt+enter", "newline"}, {"esc", "leave input"}}
	}
	return []Key{{"i/enter", "type"}, {"↑/↓", "scroll"}, {"n", "new chat"}}
}

func (c *ChatScreen) send() tea.Cmd {
	q := strings.TrimSpace(c.input.Value())
	if q == "" || c.waiting {
		return nil
	}
	c.input.Reset()
	c.history = append(c.history, chatMsg{role: "user", content: q})
	c.waiting, c.err, c.dirty = true, "", true
	c.sentAt = time.Now()
	body := map[string]any{"query": q}
	if c.convID != "" {
		body["conversationId"] = c.convID
	}
	return request(c.id, "answer", func() (any, error) {
		var resp map[string]any
		err := c.ctx.C.JSON("POST", "/api/v1/agent/query", body, &resp)
		return resp, err
	})
}

func (c *ChatScreen) Update(msg tea.Msg) (Screen, tea.Cmd) {
	switch msg := msg.(type) {
	case resultMsg:
		switch msg.tag {
		case "history":
			c.loading = false
			if msg.err != nil {
				c.err = msg.err.Error()
				break
			}
			for _, m := range msg.data.([]map[string]any) {
				c.history = append(c.history, chatMsg{role: str(m, "role"), content: str(m, "content")})
			}
		case "answer":
			c.waiting = false
			if msg.err != nil {
				c.err = msg.err.Error()
				break
			}
			resp := msg.data.(map[string]any)
			c.history = append(c.history, chatMsg{role: "assistant", content: str(resp, "answer")})
			if meta, ok := resp["metadata"].(map[string]any); ok {
				if id := str(meta, "conversationId"); id != "" {
					c.convID = id
				}
			}
		}
		c.dirty = true
		return c, nil
	case tea.KeyMsg:
		if c.focused {
			switch msg.String() {
			case "esc":
				c.focused, c.dirty = false, true
				c.input.Blur()
				return c, nil
			case "enter":
				return c, c.send()
			}
			var cmd tea.Cmd
			c.input, cmd = c.input.Update(msg)
			return c, cmd
		}
		switch msg.String() {
		case "i", "enter":
			c.focused, c.dirty = true, true
			return c, c.input.Focus()
		case "n":
			c.convID, c.history, c.err, c.title, c.dirty = "", nil, "", "New chat", true
			c.focused = true
			return c, c.input.Focus()
		}
		var cmd tea.Cmd
		c.vp, cmd = c.vp.Update(msg)
		return c, cmd
	}
	return c, nil
}

func (c *ChatScreen) View(w, h int) string {
	c.input.SetWidth(w)
	inputH := c.input.Height() + 1
	c.vp.Width, c.vp.Height = w, max(h-inputH-1, 3)

	if c.dirty || c.lastW != w {
		c.lastW, c.dirty = w, false
		var b strings.Builder
		if c.loading {
			b.WriteString(stDim.Render("Loading conversation…") + "\n")
		}
		if len(c.history) == 0 && !c.loading {
			if c.focused {
				b.WriteString(stDim.Render("Type your question below. Answers can use your knowledge base, finance and travel data.") + "\n")
			} else {
				b.WriteString(stDim.Render("Press enter to start typing. Answers can use your knowledge base, finance and travel data.") + "\n")
			}
		}
		for i := range c.history {
			m := &c.history[i]
			if m.role == "user" {
				b.WriteString(stKey.Render("You") + "\n" + m.content + "\n\n")
				continue
			}
			if m.renderedW != w {
				m.rendered, m.renderedW = markdown(m.content, w, c.ctx.Dark), w
			}
			b.WriteString(stGreen.Bold(true).Render("Agent") + "\n" + m.rendered + "\n\n")
		}
		if c.waiting {
			b.WriteString(stDim.Render(fmt.Sprintf("Agent is thinking… (sent %s)", c.sentAt.Format("15:04:05"))) + "\n")
		}
		if c.err != "" {
			b.WriteString(stRed.Render("error: "+c.err) + "\n")
		}
		c.vp.SetContent(b.String())
		c.vp.GotoBottom()
	}
	sep := stDim.Render(strings.Repeat("─", w))
	return c.vp.View() + "\n" + sep + "\n" + c.input.View()
}

// ── Conversations ─────────────────────────────────────────────────────────────

func newConversationsScreen(ctx *Ctx) Screen { return conversationsList(ctx, false) }

func conversationsList(ctx *Ctx, archived bool) *ListScreen {
	path, title := "/api/v1/agent/conversations", "Conversations"
	if archived {
		path, title = path+"/archived", "Archived"
	}
	l := newList(title, []Column{{"TITLE", 0}, {"MESSAGES", 9}, {"MODEL", 18}, {"UPDATED", 16}}, func() ([]Row, error) {
		var items []map[string]any
		if err := ctx.C.JSON("GET", path, nil, &items); err != nil {
			return nil, err
		}
		rows := make([]Row, 0, len(items))
		for _, c := range items {
			title := str(c, "title")
			if title == "" {
				title = stDim.Render("(untitled)")
			}
			updated := str(c, "updatedAt")
			if updated == "" {
				updated = str(c, "createdAt")
			}
			rows = append(rows, Row{ID: str(c, "id"), Data: c, Cells: []string{
				title, num(c["messageCount"]), orDash(str(c, "selectedModel")), shortTime(updated)}})
		}
		return rows, nil
	})
	l.empty = "No conversations yet. Start one in the Chat tab."
	l.enter = func(_ *ListScreen, r *Row) tea.Cmd {
		ch := newChat(ctx, r.ID, ansiStrip(r.Cells[0]))
		ch.focused = false
		ch.input.Blur()
		return push(ch)
	}
	verb, endpoint := "archive", "/archive"
	if archived {
		verb, endpoint = "unarchive", "/unarchive"
	}
	l.actions = []Action{
		{Key: "a", Desc: verb, NeedsRow: true, Run: func(l *ListScreen, r *Row) tea.Cmd {
			return actThenReload(l, "Conversation "+verb+"d.", func() error {
				return ctx.C.JSON("PATCH", "/api/v1/agent/conversations/"+r.ID+endpoint, nil, nil)
			})
		}},
		{Key: "d", Desc: "delete", NeedsRow: true, Run: func(l *ListScreen, r *Row) tea.Cmd {
			return confirm(fmt.Sprintf("Delete conversation %q?\nThis can't be undone.", ansiStrip(r.Cells[0])),
				actThenReload(l, "Conversation deleted.", func() error {
					return ctx.C.JSON("DELETE", "/api/v1/agent/conversations/"+r.ID, nil, nil)
				}))
		}},
	}
	if !archived {
		l.actions = append(l.actions, Action{Key: "v", Desc: "archived", Run: func(*ListScreen, *Row) tea.Cmd {
			return push(conversationsList(ctx, true))
		}})
	}
	return l
}
