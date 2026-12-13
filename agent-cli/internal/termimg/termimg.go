// Package termimg draws images in a terminal: full resolution through the
// Kitty or iTerm2 graphics protocols where supported, and colored half-block
// characters everywhere else.
package termimg

import (
	"bytes"
	"encoding/base64"
	"fmt"
	"image"
	"image/png"
	"io"
	"os"
	"strings"

	"github.com/muesli/termenv"
)

// Protocol is a terminal graphics protocol.
type Protocol int

const (
	None   Protocol = iota // half-blocks only
	Kitty                  // Kitty graphics protocol (kitty, Ghostty)
	ITerm2                 // iTerm2 inline images (iTerm2, WezTerm)
)

func (p Protocol) String() string {
	switch p {
	case Kitty:
		return "kitty"
	case ITerm2:
		return "iterm2"
	default:
		return "half-blocks"
	}
}

// Detect picks the best protocol for the current terminal. Inside tmux the
// escape sequences need passthrough, so it falls back to half-blocks.
func Detect() Protocol {
	if os.Getenv("TMUX") != "" || os.Getenv("AGENT_CLI_NO_GRAPHICS") != "" {
		return None
	}
	term, prog := os.Getenv("TERM"), os.Getenv("TERM_PROGRAM")
	switch {
	case term == "xterm-kitty" || os.Getenv("KITTY_WINDOW_ID") != "" ||
		prog == "ghostty" || term == "xterm-ghostty":
		return Kitty
	case prog == "iTerm.app" || os.Getenv("LC_TERMINAL") == "iTerm2" || prog == "WezTerm":
		return ITerm2
	}
	return None
}

var profile = termenv.ColorProfile()

// SetProfile overrides the detected color profile (used by tests).
func SetProfile(p termenv.Profile) { profile = p }

// Fit returns the largest cols x rows cell box that holds an image of the
// given pixel size inside maxCols x maxRows, assuming cells are twice as tall
// as they are wide.
func Fit(imgW, imgH, maxCols, maxRows int) (cols, rows int) {
	if imgW <= 0 || imgH <= 0 || maxCols <= 0 || maxRows <= 0 {
		return 0, 0
	}
	cols = maxCols
	rows = (cols*imgH + imgW) / (2 * imgW)
	if rows > maxRows {
		rows = maxRows
		cols = (rows*2*imgW + imgH/2) / imgH
	}
	return max(cols, 1), max(rows, 1)
}

// HalfBlock renders img into at most maxCols x maxRows cells using the upper
// half-block character, two vertical pixels per cell. Lines are not padded.
func HalfBlock(img image.Image, maxCols, maxRows int) string {
	b := img.Bounds()
	cols, rows := Fit(b.Dx(), b.Dy(), maxCols, maxRows)
	if cols == 0 {
		return ""
	}
	pxH := rows * 2
	var sb strings.Builder
	for row := 0; row < rows; row++ {
		for col := 0; col < cols; col++ {
			top := sample(img, col, row*2, cols, pxH)
			bot := sample(img, col, row*2+1, cols, pxH)
			sb.WriteString(cell(top, bot))
		}
		if profile != termenv.Ascii {
			sb.WriteString("\x1b[0m")
		}
		if row < rows-1 {
			sb.WriteByte('\n')
		}
	}
	return sb.String()
}

type rgb struct{ r, g, b uint8 }

func cell(top, bot rgb) string {
	if profile == termenv.Ascii {
		// No color: pick a density character from luminance.
		ramp := " .:-=+*#%@"
		l := (int(top.r)*3 + int(top.g)*6 + int(top.b) + int(bot.r)*3 + int(bot.g)*6 + int(bot.b)) / 20
		return string(ramp[l*(len(ramp)-1)/255])
	}
	fg := profile.Color(hex(top)).Sequence(false)
	bg := profile.Color(hex(bot)).Sequence(true)
	return "\x1b[" + fg + ";" + bg + "m▀"
}

func hex(c rgb) string { return fmt.Sprintf("#%02x%02x%02x", c.r, c.g, c.b) }

// sample averages the source pixels that map onto target pixel (x, y) of a
// w x h grid.
func sample(img image.Image, x, y, w, h int) rgb {
	b := img.Bounds()
	x0 := b.Min.X + x*b.Dx()/w
	x1 := b.Min.X + (x+1)*b.Dx()/w
	y0 := b.Min.Y + y*b.Dy()/h
	y1 := b.Min.Y + (y+1)*b.Dy()/h
	if x1 <= x0 {
		x1 = x0 + 1
	}
	if y1 <= y0 {
		y1 = y0 + 1
	}
	// Cap the work per cell on big images: step through at most 4x4 samples.
	sx, sy := max((x1-x0)/4, 1), max((y1-y0)/4, 1)
	var r, g, bl, n uint32
	for yy := y0; yy < y1; yy += sy {
		for xx := x0; xx < x1; xx += sx {
			cr, cg, cb, _ := img.At(xx, yy).RGBA()
			r, g, bl, n = r+cr>>8, g+cg>>8, bl+cb>>8, n+1
		}
	}
	return rgb{uint8(r / n), uint8(g / n), uint8(bl / n)}
}

// Write draws img at the cursor through a graphics protocol, sized to
// cols x rows cells. raw holds the encoded source (JPEG/PNG) for iTerm2.
func Write(w io.Writer, p Protocol, img image.Image, raw []byte, cols, rows int) error {
	switch p {
	case Kitty:
		var buf bytes.Buffer
		if err := png.Encode(&buf, img); err != nil {
			return err
		}
		data := base64.StdEncoding.EncodeToString(buf.Bytes())
		const chunk = 4096
		for i := 0; i < len(data); i += chunk {
			end := min(i+chunk, len(data))
			more := 0
			if end < len(data) {
				more = 1
			}
			if i == 0 {
				fmt.Fprintf(w, "\x1b_Ga=T,f=100,q=2,c=%d,r=%d,m=%d;%s\x1b\\", cols, rows, more, data[i:end])
			} else {
				fmt.Fprintf(w, "\x1b_Gm=%d;%s\x1b\\", more, data[i:end])
			}
		}
		return nil
	case ITerm2:
		fmt.Fprintf(w, "\x1b]1337;File=inline=1;size=%d;width=%d;height=%d;preserveAspectRatio=1:%s\a",
			len(raw), cols, rows, base64.StdEncoding.EncodeToString(raw))
		return nil
	}
	return fmt.Errorf("terminal graphics are not supported here")
}

// Clear removes images drawn with the Kitty protocol.
func Clear(w io.Writer, p Protocol) {
	if p == Kitty {
		fmt.Fprint(w, "\x1b_Ga=d,q=2\x1b\\")
	}
}
