// Package opener hands a local file to an external application: the OS
// default app, or a web browser (Chrome when installed).
package opener

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
)

// Launchers are run by absolute path, never looked up in $PATH: a directory
// the user (or a project they're in) can write to could otherwise shadow them.
const macOpen = "/usr/bin/open"

// unixBinDirs are the root-owned directories searched on Linux and the BSDs.
var unixBinDirs = []string{"/usr/bin", "/bin", "/usr/local/bin", "/snap/bin", "/run/current-system/sw/bin"}

// findBin returns the first of names that is an executable file in dirs.
func findBin(dirs []string, names ...string) (string, bool) {
	for _, name := range names {
		for _, dir := range dirs {
			p := filepath.Join(dir, name)
			if info, err := os.Stat(p); err == nil && info.Mode().IsRegular() && info.Mode()&0o111 != 0 {
				return p, true
			}
		}
	}
	return "", false
}

// ErrRemote is returned when the CLI runs over SSH: an external app would
// open on the remote machine, where the user can't see it.
var ErrRemote = errors.New("this is a remote (SSH) session, so the file would open on the remote machine; save it instead")

// Remote reports whether the CLI is running inside an SSH session.
func Remote() bool {
	return os.Getenv("SSH_CONNECTION") != "" || os.Getenv("SSH_TTY") != ""
}

// Default opens path with the OS default application for its type.
func Default(path string) error {
	if Remote() {
		return ErrRemote
	}
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "darwin":
		cmd = exec.Command(macOpen, path)
	case "windows":
		dir, err := systemDir()
		if err != nil {
			return err
		}
		cmd = exec.Command(filepath.Join(dir, "rundll32.exe"), "url.dll,FileProtocolHandler", path)
	default:
		bin, ok := findBin(unixBinDirs, "xdg-open")
		if !ok {
			return errors.New("xdg-open isn't installed, so the file can't be opened; save it instead")
		}
		cmd = exec.Command(bin, path)
	}
	return start(cmd)
}

// Browser opens path in Google Chrome when it's installed, otherwise in the
// system's default handler.
func Browser(path string) error {
	if Remote() {
		return ErrRemote
	}
	switch runtime.GOOS {
	case "darwin":
		if err := exec.Command(macOpen, "-Ra", "Google Chrome").Run(); err == nil {
			return start(exec.Command(macOpen, "-a", "Google Chrome", path))
		}
	case "windows":
		dir, err := systemDir()
		if err != nil {
			return err
		}
		return start(exec.Command(filepath.Join(dir, "cmd.exe"), "/c", "start", "", "chrome", path))
	default:
		if bin, ok := findBin(unixBinDirs, "google-chrome", "google-chrome-stable", "chromium", "chromium-browser"); ok {
			return start(exec.Command(bin, path))
		}
	}
	return Default(path)
}

func start(cmd *exec.Cmd) error {
	if err := cmd.Start(); err != nil {
		return err
	}
	// Don't block the TUI; reap the launcher in the background.
	go func() { _ = cmd.Wait() }()
	return nil
}
