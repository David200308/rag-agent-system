package tui

import (
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/charmbracelet/bubbles/textinput"
	tea "github.com/charmbracelet/bubbletea"
)

type FieldKind int

const (
	Text   FieldKind = iota
	Number           // float
	Int
	Select // fixed options, cycled with ←/→
	Toggle // yes/no
	List   // comma-separated → []string
)

// Field is one form input.
type Field struct {
	Key, Label  string
	Kind        FieldKind
	Options     []string
	Value       string
	Required    bool
	Placeholder string
	// Show, if set, hides the field unless it returns true for the current values.
	Show func(v map[string]string) bool
}

// FormScreen edits a set of fields and submits them as typed values.
type FormScreen struct {
	base
	title  string
	fields []Field
	inputs []textinput.Model
	focus  int // len(fields) = the Save button
	submit func(vals map[string]any) (any, error)
	done   func(result any) tea.Cmd
	saving bool
	err    string
}

func newForm(title string, fields []Field, submit func(map[string]any) (any, error), done func(any) tea.Cmd) *FormScreen {
	f := &FormScreen{base: newBase(), title: title, fields: fields, submit: submit, done: done}
	for i := range f.fields {
		fd := &f.fields[i]
		if fd.Kind == Select && len(fd.Options) > 0 {
			if fd.Value == "" {
				fd.Value = fd.Options[0]
			} else if !slices.Contains(fd.Options, fd.Value) {
				fd.Options = append([]string{fd.Value}, fd.Options...)
			}
		}
		if fd.Kind == Toggle && fd.Value == "" {
			fd.Value = "false"
		}
		ti := textinput.New()
		ti.Prompt = ""
		ti.Placeholder = fd.Placeholder
		ti.CharLimit = 2000
		ti.SetValue(fd.Value)
		f.inputs = append(f.inputs, ti)
	}
	f.focus = -1
	f.move(1)
	return f
}

func (f *FormScreen) Title() string   { return f.title }
func (f *FormScreen) Capturing() bool { return true }
func (f *FormScreen) Init() tea.Cmd   { return textinput.Blink }

func (f *FormScreen) Keys() []Key {
	return []Key{{"↑/↓", "field"}, {"←/→", "choose"}, {"ctrl+s", "save"}, {"esc", "cancel"}}
}

func (f *FormScreen) values() map[string]string {
	v := map[string]string{}
	for i, fd := range f.fields {
		if fd.Kind == Select || fd.Kind == Toggle {
			v[fd.Key] = fd.Value
		} else {
			v[fd.Key] = f.inputs[i].Value()
		}
	}
	return v
}

func (f *FormScreen) visible(i int) bool {
	return f.fields[i].Show == nil || f.fields[i].Show(f.values())
}

// move shifts focus by dir, skipping hidden fields; the Save button sits at len(fields).
func (f *FormScreen) move(dir int) {
	n := len(f.fields) + 1
	for step := 0; step < n; step++ {
		f.focus = (f.focus + dir + n) % n
		if f.focus == len(f.fields) || f.visible(f.focus) {
			break
		}
	}
	for i := range f.inputs {
		if i == f.focus {
			f.inputs[i].Focus()
		} else {
			f.inputs[i].Blur()
		}
	}
}

func (f *FormScreen) cycle(dir int) {
	if f.focus >= len(f.fields) {
		return
	}
	fd := &f.fields[f.focus]
	switch fd.Kind {
	case Select:
		i := slices.Index(fd.Options, fd.Value)
		fd.Value = fd.Options[(i+dir+len(fd.Options))%len(fd.Options)]
	case Toggle:
		if fd.Value == "true" {
			fd.Value = "false"
		} else {
			fd.Value = "true"
		}
	}
}

// typed converts the visible fields to JSON-ready values.
func (f *FormScreen) typed() (map[string]any, error) {
	out := map[string]any{}
	vals := f.values()
	for i, fd := range f.fields {
		if !f.visible(i) {
			continue
		}
		raw := strings.TrimSpace(vals[fd.Key])
		if raw == "" && fd.Required {
			return nil, fmt.Errorf("%s is required", fd.Label)
		}
		switch fd.Kind {
		case Number:
			if raw == "" {
				continue
			}
			n, err := strconv.ParseFloat(strings.ReplaceAll(raw, ",", ""), 64)
			if err != nil {
				return nil, fmt.Errorf("%s must be a number", fd.Label)
			}
			out[fd.Key] = n
		case Int:
			if raw == "" {
				continue
			}
			n, err := strconv.Atoi(raw)
			if err != nil {
				return nil, fmt.Errorf("%s must be a whole number", fd.Label)
			}
			out[fd.Key] = n
		case Toggle:
			out[fd.Key] = raw == "true"
		case List:
			items := []string{}
			for _, p := range strings.Split(raw, ",") {
				if p = strings.TrimSpace(p); p != "" {
					items = append(items, p)
				}
			}
			out[fd.Key] = items
		default:
			out[fd.Key] = raw
		}
	}
	return out, nil
}

func (f *FormScreen) Update(msg tea.Msg) (Screen, tea.Cmd) {
	switch msg := msg.(type) {
	case resultMsg:
		f.saving = false
		if msg.err != nil {
			f.err = msg.err.Error()
			return f, nil
		}
		return f, f.done(msg.data)
	case tea.KeyMsg:
		if f.saving {
			return f, nil
		}
		switch msg.String() {
		case "esc":
			return f, pop(false)
		case "ctrl+s":
			return f, f.save()
		case "down", "tab":
			f.move(1)
			return f, nil
		case "up", "shift+tab":
			f.move(-1)
			return f, nil
		case "enter":
			if f.focus == len(f.fields) {
				return f, f.save()
			}
			f.move(1)
			return f, nil
		case "left", "right", " ":
			if f.focus < len(f.fields) {
				k := f.fields[f.focus].Kind
				if k == Select || k == Toggle {
					dir := 1
					if msg.String() == "left" {
						dir = -1
					}
					f.cycle(dir)
					return f, nil
				}
			}
		}
		if f.focus < len(f.fields) {
			var cmd tea.Cmd
			f.inputs[f.focus], cmd = f.inputs[f.focus].Update(msg)
			return f, cmd
		}
	}
	return f, nil
}

func (f *FormScreen) save() tea.Cmd {
	vals, err := f.typed()
	if err != nil {
		f.err = err.Error()
		return nil
	}
	f.err, f.saving = "", true
	return request(f.id, "save", func() (any, error) { return f.submit(vals) })
}

func (f *FormScreen) View(w, h int) string {
	labelW := 4
	for _, fd := range f.fields {
		labelW = max(labelW, len(fd.Label)+2)
	}
	var b strings.Builder
	for i, fd := range f.fields {
		if !f.visible(i) {
			continue
		}
		label := fd.Label
		if fd.Required {
			label += " *"
		}
		marker := "  "
		if i == f.focus {
			marker = stKey.Render("▸ ")
			label = stBold.Render(label)
		}
		var val string
		switch fd.Kind {
		case Select:
			val = "‹ " + fd.Value + " ›"
			if i == f.focus {
				val = stSel.Render(val)
			}
		case Toggle:
			val = "[ ] no"
			if fd.Value == "true" {
				val = "[x] yes"
			}
			if i == f.focus {
				val = stSel.Render(val)
			}
		default:
			f.inputs[i].Width = max(w-labelW-6, 10)
			val = f.inputs[i].View()
		}
		b.WriteString(marker + fit(label, labelW) + val + "\n")
	}
	btn := "[ Save ]"
	if f.focus == len(f.fields) {
		btn = stSel.Render(btn)
	}
	b.WriteString("\n  " + btn)
	if f.saving {
		b.WriteString("  " + stDim.Render("Saving…"))
	}
	if f.err != "" {
		b.WriteString("\n\n  " + stRed.Render(f.err))
	}
	return b.String()
}
