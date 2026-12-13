package cmd

import (
	"fmt"

	"github.com/spf13/cobra"

	"agent-cli/internal/tui"
)

var uiCmd = &cobra.Command{
	Use:   "ui",
	Short: "Open the full-screen terminal app (arrow keys, no IDs needed)",
	Long: `Open the full-screen terminal app.

Browse chat, conversations, workflows, finances and trips with the arrow keys:
enter opens, esc goes back, / filters, 1-5 or tab switches sections, q quits.
Trip photos are drawn in the terminal (full quality in Kitty, Ghostty, iTerm2
and WezTerm); files can be previewed, saved, or opened in your PDF viewer or
browser after you allow it (see: agent-cli auth config --open-files).`,
	RunE: func(cmd *cobra.Command, args []string) error {
		if cfg.Token == "" {
			return fmt.Errorf("not logged in — run: agent-cli auth login")
		}
		return tui.Run(newClient(), cfg)
	},
}

func init() {
	rootCmd.AddCommand(uiCmd)
}
