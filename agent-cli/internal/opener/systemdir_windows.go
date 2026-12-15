package opener

import "golang.org/x/sys/windows"

// systemDir asks Windows for its System32 directory rather than trusting
// %SystemRoot%, which the environment can override.
func systemDir() (string, error) { return windows.GetSystemDirectory() }
