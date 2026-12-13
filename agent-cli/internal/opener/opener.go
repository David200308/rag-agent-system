// Package opener hands a local file to an external application: the OS
// default app, or a web browser (Chrome when installed).
package opener

import (
	"errors"
	"os"
	"os/exec"
	"runtime"
)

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
		cmd = exec.Command("open", path)
	case "windows":
		cmd = exec.Command("rundll32", "url.dll,FileProtocolHandler", path)
	default:
		cmd = exec.Command("xdg-open", path)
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
		if err := exec.Command("open", "-Ra", "Google Chrome").Run(); err == nil {
			return start(exec.Command("open", "-a", "Google Chrome", path))
		}
	case "windows":
		return start(exec.Command("cmd", "/c", "start", "", "chrome", path))
	default:
		for _, bin := range []string{"google-chrome", "google-chrome-stable", "chromium", "chromium-browser"} {
			if p, err := exec.LookPath(bin); err == nil {
				return start(exec.Command(p, path))
			}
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
