//go:build !windows

package opener

import "errors"

func systemDir() (string, error) { return "", errors.New("not running on Windows") }
