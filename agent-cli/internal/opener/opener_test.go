package opener

import (
	"os"
	"path/filepath"
	"testing"
)

func TestFindBinIgnoresPath(t *testing.T) {
	evil, trusted := t.TempDir(), t.TempDir()
	for _, dir := range []string{evil, trusted} {
		if err := os.WriteFile(filepath.Join(dir, "tool"), nil, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(trusted, "plain"), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", evil)

	if got, ok := findBin([]string{trusted}, "missing", "tool"); !ok || got != filepath.Join(trusted, "tool") {
		t.Errorf("findBin = %q, %v", got, ok)
	}
	if got, ok := findBin([]string{trusted}, "plain"); ok {
		t.Errorf("found non-executable %q", got)
	}
}
