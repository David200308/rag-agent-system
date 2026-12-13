package tui

import (
	"bytes"
	"fmt"
	"image"
	_ "image/jpeg" // decode server-made thumbnails/previews
	_ "image/png"
	"io"
	"os"
	"path/filepath"
	"strings"

	tea "github.com/charmbracelet/bubbletea"
	"golang.org/x/term"

	"agent-cli/internal/opener"
	"agent-cli/internal/termimg"
)

const (
	thumbCols = 20
	thumbRows = 8
	maxDecode = 4096 // refuse absurd image dimensions (decompression bombs)
)

type imgResult struct {
	img image.Image
	raw []byte
}

// fetchImage downloads and decodes a memory asset (thumb or preview, always JPEG).
func fetchImage(ctx *Ctx, tripID, memID, asset string) (imgResult, error) {
	status, data, err := ctx.C.Raw("GET", "/api/v1/travel/"+tripID+"/memories/"+memID+"/"+asset, nil)
	if err != nil {
		return imgResult{}, err
	}
	if status >= 400 {
		return imgResult{}, fmt.Errorf("HTTP %d", status)
	}
	cfg, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		return imgResult{}, err
	}
	if cfg.Width > maxDecode || cfg.Height > maxDecode {
		return imgResult{}, fmt.Errorf("image too large to preview (%dx%d)", cfg.Width, cfg.Height)
	}
	img, _, err := image.Decode(bytes.NewReader(data))
	return imgResult{img: img, raw: data}, err
}

// Gallery shows a trip's photos as a grid of half-block thumbnails.
type Gallery struct {
	base
	ctx     *Ctx
	t       trip
	items   []map[string]any
	loaded  bool
	err     error
	cursor  int
	cols    int
	offset  int               // first visible grid row
	thumbs  map[string]string // rendered half-block text
	failed  map[string]bool
	pending map[string]bool
}

func newGallery(ctx *Ctx, t trip) *Gallery {
	return &Gallery{base: newBase(), ctx: ctx, t: t, cols: 1,
		thumbs: map[string]string{}, failed: map[string]bool{}, pending: map[string]bool{}}
}

func (g *Gallery) Title() string { return "Memories" }
func (g *Gallery) Init() tea.Cmd {
	return request(g.id, "list", func() (any, error) {
		var items []map[string]any
		err := g.ctx.C.JSON("GET", "/api/v1/travel/"+g.t.id()+"/memories", nil, &items)
		return items, err
	})
}

func (g *Gallery) Keys() []Key {
	keys := []Key{{"←↑↓→", "move"}, {"enter", "view"}}
	if len(g.items) > 0 {
		keys = append(keys, Key{"o", "open original"})
	}
	return keys
}

// loadVisible requests thumbnails for the rows on screen (4 at a time at most).
func (g *Gallery) loadVisible(visibleRows int) tea.Cmd {
	var cmds []tea.Cmd
	start := g.offset * g.cols
	end := min(len(g.items), start+(visibleRows+1)*g.cols)
	for i := start; i < end && len(g.pending) < 4; i++ {
		m := g.items[i]
		id := str(m, "id")
		if _, ok := g.thumbs[id]; ok || g.failed[id] || g.pending[id] || !boolOf(m, "hasThumb") {
			continue
		}
		g.pending[id] = true
		tripID := g.t.id()
		cmds = append(cmds, request(g.id, "thumb:"+id, func() (any, error) {
			r, err := fetchImage(g.ctx, tripID, id, "thumb")
			if err != nil {
				return nil, err
			}
			return termimg.HalfBlock(r.img, thumbCols, thumbRows), nil
		}))
	}
	return tea.Batch(cmds...)
}

func (g *Gallery) Update(msg tea.Msg) (Screen, tea.Cmd) {
	switch msg := msg.(type) {
	case resultMsg:
		if msg.tag == "list" {
			g.loaded, g.err = true, msg.err
			if msg.err == nil {
				g.items, _ = msg.data.([]map[string]any)
			}
			return g, g.loadVisible(4)
		}
		if id, ok := strings.CutPrefix(msg.tag, "thumb:"); ok {
			delete(g.pending, id)
			if msg.err != nil {
				g.failed[id] = true
			} else {
				g.thumbs[id], _ = msg.data.(string)
			}
			return g, g.loadVisible(4)
		}
	case tea.KeyMsg:
		n := len(g.items)
		if n == 0 {
			return g, nil
		}
		switch msg.String() {
		case "left", "h":
			g.cursor = max(g.cursor-1, 0)
		case "right", "l":
			g.cursor = min(g.cursor+1, n-1)
		case "up", "k":
			if g.cursor-g.cols >= 0 {
				g.cursor -= g.cols
			}
		case "down", "j":
			g.cursor = min(g.cursor+g.cols, n-1)
		case "enter":
			return g, push(newPhoto(g.ctx, g.t, g.items, g.cursor))
		case "o":
			return g, openOriginal(g.ctx, g.t, g.items[g.cursor])
		}
		return g, g.loadVisible(4)
	}
	return g, nil
}

func (g *Gallery) View(w, h int) string {
	switch {
	case g.err != nil:
		return stRed.Render("Couldn't load: " + g.err.Error())
	case !g.loaded:
		return stDim.Render("Loading…")
	case len(g.items) == 0:
		return stDim.Render("No photos yet. Add them from the web or iOS app.")
	}
	cellW, cellH := thumbCols+2, thumbRows+2
	g.cols = max(w/cellW, 1)
	visibleRows := max(h/cellH, 1)
	row := g.cursor / g.cols
	if row < g.offset {
		g.offset = row
	}
	if row >= g.offset+visibleRows {
		g.offset = row - visibleRows + 1
	}
	var out []string
	for r := g.offset; r < g.offset+visibleRows; r++ {
		var cells []string
		for c := 0; c < g.cols; c++ {
			i := r*g.cols + c
			if i >= len(g.items) {
				break
			}
			cells = append(cells, g.cell(i))
		}
		if len(cells) == 0 {
			break
		}
		out = append(out, joinBlocks(cells, thumbRows+2))
	}
	footer := stDim.Render(fmt.Sprintf("%d of %d · images: %s", g.cursor+1, len(g.items), g.ctx.Proto))
	return strings.Join(out, "\n") + "\n" + footer
}

func (g *Gallery) cell(i int) string {
	m := g.items[i]
	id := str(m, "id")
	art, ok := g.thumbs[id]
	if !ok {
		label := "loading…"
		if g.failed[id] || !boolOf(m, "hasThumb") {
			label = "no preview"
		}
		art = strings.Repeat("\n", thumbRows/2) + fit(stDim.Render("  "+label), thumbCols)
	}
	lines := strings.Split(art, "\n")
	for len(lines) < thumbRows {
		lines = append(lines, "")
	}
	for j := range lines {
		lines[j] = fit(lines[j], thumbCols)
	}
	caption := str(m, "caption")
	if caption == "" {
		caption = str(m, "takenDate")
	}
	if boolOf(m, "live") {
		caption = "◉ " + caption
	}
	cap := fit(caption, thumbCols)
	mark := " "
	if i == g.cursor {
		cap = stSel.Render(cap)
		mark = stKey.Render("▌")
	}
	for j := range lines {
		lines[j] = mark + lines[j] + " "
	}
	return strings.Join(lines, "\n") + "\n" + mark + cap + " \n"
}

// joinBlocks lays multi-line blocks side by side.
func joinBlocks(blocks []string, height int) string {
	split := make([][]string, len(blocks))
	for i, b := range blocks {
		split[i] = strings.Split(b, "\n")
	}
	var out []string
	for r := 0; r < height; r++ {
		var line strings.Builder
		for _, s := range split {
			if r < len(s) {
				line.WriteString(s[r])
			}
		}
		out = append(out, line.String())
	}
	return strings.Join(out, "\n")
}

// openOriginal downloads the original photo (HEIC/RAW/JPEG…) and opens it externally.
func openOriginal(ctx *Ctx, t trip, m map[string]any) tea.Cmd {
	f := map[string]any{"filename": str(m, "filename")}
	return func() tea.Msg {
		status, data, err := ctx.C.Raw("GET", "/api/v1/travel/"+t.id()+"/memories/"+str(m, "id")+"/original", nil)
		if err == nil && status >= 400 {
			err = fmt.Errorf("download failed (HTTP %d)", status)
		}
		if err != nil {
			return toastMsg{text: err.Error(), err: true}
		}
		return photoOpenCmd(ctx, f, data)()
	}
}

// photoOpenCmd is openCmd for images: keeps the photo's own extension.
func photoOpenCmd(ctx *Ctx, f map[string]any, data []byte) tea.Cmd {
	name := strings.TrimSpace(unsafeName.ReplaceAllString(filepath.Base(str(f, "filename")), "_"))
	if name == "" {
		name = "photo.jpg"
	}
	doOpen := func() tea.Msg {
		dir, err := ctx.TempDir()
		if err != nil {
			return toastMsg{text: err.Error(), err: true}
		}
		sub, err := os.MkdirTemp(dir, "p-")
		if err != nil {
			return toastMsg{text: err.Error(), err: true}
		}
		p := filepath.Join(sub, name)
		if err := os.WriteFile(p, data, 0o600); err != nil {
			return toastMsg{text: err.Error(), err: true}
		}
		if err := opener.Default(p); err != nil {
			return toastMsg{text: err.Error(), err: true}
		}
		return toastMsg{text: "Opened " + name + "."}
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
			prompt:  fmt.Sprintf("Open %s in your photo viewer?", stBold.Render(name)),
			choices: map[string]tea.Cmd{"y": doOpen, "a": always},
			hint:    "y open · a always allow · any other key cancels",
		}
	}
}

// ── Single photo ──────────────────────────────────────────────────────────────

type Photo struct {
	base
	ctx    *Ctx
	t      trip
	items  []map[string]any
	i      int
	cache  map[string]imgResult
	errs   map[string]error
	art    string
	artKey string
}

func newPhoto(ctx *Ctx, t trip, items []map[string]any, i int) *Photo {
	return &Photo{base: newBase(), ctx: ctx, t: t, items: items, i: i,
		cache: map[string]imgResult{}, errs: map[string]error{}}
}

func (p *Photo) cur() map[string]any { return p.items[p.i] }
func (p *Photo) Title() string {
	if c := str(p.cur(), "caption"); c != "" {
		return c
	}
	return str(p.cur(), "filename")
}

func (p *Photo) Keys() []Key {
	keys := []Key{{"←/→", "prev/next"}}
	if p.ctx.Proto != termimg.None {
		keys = append(keys, Key{"f", "full quality"})
	}
	return append(keys, Key{"o", "open original"})
}

func (p *Photo) load() tea.Cmd {
	m := p.cur()
	id := str(m, "id")
	if _, ok := p.cache[id]; ok || p.errs[id] != nil {
		return nil
	}
	asset := "preview"
	if !boolOf(m, "hasPreview") {
		asset = "thumb"
	}
	tripID := p.t.id()
	return request(p.id, "img:"+id, func() (any, error) { return fetchImage(p.ctx, tripID, id, asset) })
}

func (p *Photo) Init() tea.Cmd { return p.load() }

func (p *Photo) Update(msg tea.Msg) (Screen, tea.Cmd) {
	switch msg := msg.(type) {
	case resultMsg:
		if id, ok := strings.CutPrefix(msg.tag, "img:"); ok {
			if msg.err != nil {
				p.errs[id] = msg.err
			} else {
				p.cache[id] = msg.data.(imgResult)
			}
			p.artKey = ""
		}
	case tea.KeyMsg:
		switch msg.String() {
		case "left", "h":
			if p.i > 0 {
				p.i--
				p.artKey = ""
				return p, p.load()
			}
		case "right", "l":
			if p.i < len(p.items)-1 {
				p.i++
				p.artKey = ""
				return p, p.load()
			}
		case "f":
			if r, ok := p.cache[str(p.cur(), "id")]; ok && p.ctx.Proto != termimg.None {
				return p, tea.Exec(&fullImage{proto: p.ctx.Proto, img: r, caption: p.caption()}, nil)
			}
		case "o":
			return p, openOriginal(p.ctx, p.t, p.cur())
		}
	}
	return p, nil
}

func (p *Photo) caption() string {
	m := p.cur()
	parts := []string{}
	for _, k := range []string{"caption", "location", "takenDate", "takenTime"} {
		if v := str(m, k); v != "" {
			parts = append(parts, v)
		}
	}
	if boolOf(m, "live") {
		parts = append(parts, "Live Photo")
	}
	return strings.Join(parts, " · ")
}

func (p *Photo) View(w, h int) string {
	id := str(p.cur(), "id")
	info := stDim.Render(fmt.Sprintf("%d / %d  ", p.i+1, len(p.items))) + p.caption()
	if err := p.errs[id]; err != nil {
		return stRed.Render("Couldn't load photo: "+err.Error()) + "\n" + info
	}
	r, ok := p.cache[id]
	if !ok {
		return stDim.Render("Loading…") + "\n" + info
	}
	key := fmt.Sprintf("%s:%dx%d", id, w, h)
	if p.artKey != key {
		p.art, p.artKey = termimg.HalfBlock(r.img, w, max(h-2, 4)), key
	}
	return p.art + "\n" + info
}

// fullImage draws the photo at full quality outside the TUI (Bubble Tea
// suspends while it runs), then waits for a key.
type fullImage struct {
	proto   termimg.Protocol
	img     imgResult
	caption string
}

func (f *fullImage) SetStdin(io.Reader)  {}
func (f *fullImage) SetStdout(io.Writer) {}
func (f *fullImage) SetStderr(io.Writer) {}

func (f *fullImage) Run() error {
	out := os.Stdout
	cols, rows, err := term.GetSize(int(out.Fd()))
	if err != nil {
		cols, rows = 80, 24
	}
	b := f.img.img.Bounds()
	c, r := termimg.Fit(b.Dx(), b.Dy(), cols, rows-2)
	fmt.Fprint(out, "\x1b[2J\x1b[H")
	if err := termimg.Write(out, f.proto, f.img.img, f.img.raw, c, r); err != nil {
		return err
	}
	fmt.Fprintf(out, "\x1b[%d;1H%s  \x1b[2m(press any key)\x1b[0m", rows, sanitizeText(f.caption))
	if st, err := term.MakeRaw(int(os.Stdin.Fd())); err == nil {
		buf := make([]byte, 16)
		_, _ = os.Stdin.Read(buf)
		_ = term.Restore(int(os.Stdin.Fd()), st)
	}
	termimg.Clear(out, f.proto)
	fmt.Fprint(out, "\x1b[2J\x1b[H")
	return nil
}
