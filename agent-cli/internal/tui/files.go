package tui

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	tea "github.com/charmbracelet/bubbletea"

	"agent-cli/internal/opener"
)

func downloadFile(ctx *Ctx, tripID, fileID string) ([]byte, error) {
	status, data, err := ctx.C.Raw("GET", "/api/v1/travel/"+tripID+"/files/"+fileID+"/content", nil)
	if err != nil {
		return nil, err
	}
	if status == 401 {
		return nil, fmt.Errorf("session expired — run: agent-cli auth login")
	}
	if status >= 400 {
		return nil, fmt.Errorf("download failed (HTTP %d)", status)
	}
	return data, nil
}

var unsafeName = regexp.MustCompile(`[^\p{L}\p{N}._ -]+`)

// localName is the on-disk name for a downloaded trip file. The server only
// ever serves PDF or plain text, so non-PDF files are saved as text (an HTML
// upload opens as its source, never as a live page).
func localName(f map[string]any) string {
	name := strings.TrimSpace(unsafeName.ReplaceAllString(filepath.Base(str(f, "filename")), "_"))
	if name == "" || name == "." {
		name = "file"
	}
	switch str(f, "fileType") {
	case "pdf":
		if !strings.EqualFold(filepath.Ext(name), ".pdf") {
			name += ".pdf"
		}
	case "markdown":
		if ext := strings.ToLower(filepath.Ext(name)); ext != ".md" && ext != ".markdown" {
			name += ".md"
		}
	default:
		if !strings.EqualFold(filepath.Ext(name), ".txt") {
			name += ".txt"
		}
	}
	return name
}

// openCmd applies the open-files policy, then hands the file to an external app.
func openCmd(ctx *Ctx, f map[string]any, data []byte, browser bool) tea.Cmd {
	where := "your default app"
	if browser {
		where = "your browser"
	}
	name := localName(f)
	doOpen := func() tea.Msg {
		dir, err := ctx.TempDir()
		if err != nil {
			return toastMsg{text: err.Error(), err: true}
		}
		sub, err := os.MkdirTemp(dir, "f-")
		if err != nil {
			return toastMsg{text: err.Error(), err: true}
		}
		p := filepath.Join(sub, name)
		if err := os.WriteFile(p, data, 0o600); err != nil {
			return toastMsg{text: err.Error(), err: true}
		}
		open := opener.Default
		if browser {
			open = opener.Browser
		}
		if err := open(p); err != nil {
			return toastMsg{text: err.Error(), err: true}
		}
		return toastMsg{text: "Opened " + name + " in " + where + "."}
	}
	if opener.Remote() {
		return toastErr(opener.ErrRemote)
	}
	switch ctx.Cfg.OpenFilesMode() {
	case "never":
		return toast("Opening files is turned off. Enable with: agent-cli auth config --open-files ask")
	case "allow":
		return doOpen
	}
	always := func() tea.Msg {
		ctx.Cfg.OpenFiles = "allow"
		if err := ctx.Cfg.Save(); err != nil {
			return toastMsg{text: "couldn't save setting: " + err.Error(), err: true}
		}
		return doOpen()
	}
	return func() tea.Msg {
		return confirmMsg{
			prompt: fmt.Sprintf("Open %s in %s?\n\n%s",
				stBold.Render(name), where,
				stDim.Render("A temporary copy is saved on this computer and deleted when you quit.")),
			choices: map[string]tea.Cmd{"y": doOpen, "a": always},
			hint:    "y open · a always allow · any other key cancels",
		}
	}
}

// saveToDownloads writes data to ~/Downloads (or home) without overwriting.
func saveToDownloads(name string, data []byte) (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	dir := filepath.Join(home, "Downloads")
	if st, err := os.Stat(dir); err != nil || !st.IsDir() {
		dir = home
	}
	ext := filepath.Ext(name)
	stem := strings.TrimSuffix(name, ext)
	p := filepath.Join(dir, name)
	for i := 1; ; i++ {
		f, err := os.OpenFile(p, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
		if err == nil {
			_, werr := f.Write(data)
			cerr := f.Close()
			if werr != nil {
				return "", werr
			}
			return p, cerr
		}
		if !os.IsExist(err) || i > 999 {
			return "", err
		}
		p = filepath.Join(dir, fmt.Sprintf("%s (%d)%s", stem, i, ext))
	}
}

// fileViewer previews a trip file inside the terminal.
func fileViewer(ctx *Ctx, t trip, f map[string]any) *ViewerScreen {
	var data []byte
	v := newViewer(str(f, "filename"), func() (any, error) {
		d, err := downloadFile(ctx, t.id(), str(f, "id"))
		data = d
		return d, err
	}, func(raw any, w int) string {
		b, _ := raw.([]byte)
		switch str(f, "fileType") {
		case "pdf":
			if txt, ok := pdfText(b); ok {
				return stDim.Render("Text extracted from the PDF — press o to see the real layout.") + "\n\n" + txt
			}
			return stDim.Render("PDF preview needs the pdftotext tool (brew install poppler).") + "\n\n" +
				"Press " + stKey.Render("o") + " to open it in your PDF viewer, " + stKey.Render("b") +
				" for your browser, or " + stKey.Render("s") + " to save it."
		case "markdown":
			return markdown(sanitizeText(string(b)), w, ctx.Dark)
		default:
			return strings.ReplaceAll(sanitizeText(string(b)), "\t", "    ")
		}
	})
	withData := func(fn func([]byte) tea.Cmd) func(*ListScreen, *Row) tea.Cmd {
		return func(*ListScreen, *Row) tea.Cmd {
			if data == nil {
				return toast("Still loading…")
			}
			return fn(data)
		}
	}
	v.actions = []Action{
		{Key: "o", Desc: "open in app", Run: withData(func(d []byte) tea.Cmd { return openCmd(ctx, f, d, false) })},
		{Key: "b", Desc: "open in browser", Run: withData(func(d []byte) tea.Cmd { return openCmd(ctx, f, d, true) })},
		{Key: "s", Desc: "save to Downloads", Run: withData(func(d []byte) tea.Cmd {
			return func() tea.Msg {
				p, err := saveToDownloads(localName(f), d)
				if err != nil {
					return toastMsg{text: err.Error(), err: true}
				}
				return toastMsg{text: "Saved to " + p}
			}
		})},
	}
	return v
}

// pdfText extracts text with poppler's pdftotext when it's installed.
func pdfText(b []byte) (string, bool) {
	bin, err := exec.LookPath("pdftotext")
	if err != nil || len(b) == 0 {
		return "", false
	}
	c, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	cmd := exec.CommandContext(c, bin, "-layout", "-enc", "UTF-8", "-", "-")
	cmd.Stdin = bytes.NewReader(b)
	out, err := cmd.Output()
	if err != nil {
		return "", false
	}
	return sanitizeText(string(out)), true
}

// SanitizeText is sanitizeText for other packages.
func SanitizeText(s string) string { return sanitizeText(s) }

// sanitizeText drops control characters (other than newline/tab) so file
// contents can't emit terminal escape sequences.
func sanitizeText(s string) string {
	return strings.Map(func(r rune) rune {
		if r == '\n' || r == '\t' {
			return r
		}
		// C0/C1 controls, DEL, and invalid UTF-8 bytes (which a terminal
		// could read as 8-bit control codes).
		if r < 0x20 || r == 0x7f || (r >= 0x80 && r < 0xa0) || r == utf8.RuneError {
			return -1
		}
		return r
	}, s)
}
