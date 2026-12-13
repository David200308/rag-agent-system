package termimg

import (
	"image"
	"image/color"
	"strings"
	"testing"

	"github.com/charmbracelet/x/ansi"
	"github.com/muesli/termenv"
)

func TestFitKeepsAspect(t *testing.T) {
	// A 2:1 landscape image in an 80x24 box: cells are 1:2, so width-limited.
	c, r := Fit(200, 100, 80, 24)
	if c != 80 || r != 20 {
		t.Fatalf("Fit(200x100) = %dx%d, want 80x20", c, r)
	}
	// A tall image is height-limited.
	c, r = Fit(100, 400, 80, 24)
	if c != 12 || r != 24 {
		t.Fatalf("Fit(100x400) = %dx%d, want 12x24", c, r)
	}
	c, r = Fit(100, 100, 20, 40)
	if c != 20 || r != 10 {
		t.Fatalf("Fit(square) = %dx%d, want 20x10", c, r)
	}
	if c, r := Fit(0, 10, 10, 10); c != 0 || r != 0 {
		t.Fatalf("Fit with empty image = %dx%d", c, r)
	}
}

func TestHalfBlockSize(t *testing.T) {
	img := image.NewRGBA(image.Rect(0, 0, 40, 40))
	for y := 0; y < 40; y++ {
		for x := 0; x < 40; x++ {
			img.Set(x, y, color.RGBA{uint8(x * 6), uint8(y * 6), 128, 255})
		}
	}
	for _, p := range []termenv.Profile{termenv.TrueColor, termenv.ANSI256, termenv.Ascii} {
		SetProfile(p)
		out := HalfBlock(img, 20, 10)
		lines := strings.Split(out, "\n")
		if len(lines) != 10 {
			t.Fatalf("profile %v: %d lines, want 10", p, len(lines))
		}
		for _, l := range lines {
			if w := ansi.StringWidth(l); w != 20 {
				t.Fatalf("profile %v: line width %d, want 20", p, w)
			}
		}
	}
}
