package cmd

import (
	"bufio"
	"fmt"
	"os"
	"strings"

	"github.com/spf13/cobra"

	"agent-cli/internal/identity"
	"agent-cli/internal/style"
)

var authCmd = &cobra.Command{
	Use:   "auth",
	Short: "Login, logout, and check authentication status",
}

var authLoginCmd = &cobra.Command{
	Use:   "login",
	Short: "Authenticate via email OTP",
	RunE: func(cmd *cobra.Command, args []string) error {
		reader := bufio.NewReader(os.Stdin)

		fmt.Print("Email: ")
		email, _ := reader.ReadString('\n')
		email = strings.TrimSpace(email)
		if email == "" {
			return fmt.Errorf("email is required")
		}

		c := newClient()
		var otpResp map[string]string
		if err := c.JSON("POST", "/api/v1/auth/request-otp",
			map[string]string{"email": email}, &otpResp); err != nil {
			return err
		}
		if msg, ok := otpResp["message"]; ok {
			fmt.Println(msg)
		}

		fmt.Print("Code: ")
		code, _ := reader.ReadString('\n')
		code = strings.TrimSpace(code)
		if code == "" {
			return fmt.Errorf("code is required")
		}

		var verifyResp map[string]string
		if err := c.JSON("POST", "/api/v1/auth/verify-otp",
			map[string]string{"email": email, "code": code}, &verifyResp); err != nil {
			return err
		}

		token, ok := verifyResp["token"]
		if !ok || token == "" {
			return fmt.Errorf("no token in response")
		}

		cfg.Token = token
		cfg.Email = email
		if err := cfg.Save(); err != nil {
			return fmt.Errorf("failed to save config: %w", err)
		}

		// Register CLI public key with the server so requests can be signed
		pubKey, err := identity.PublicKeyBase64()
		if err != nil {
			fmt.Fprintf(os.Stderr, "warning: could not generate CLI key: %v\n", err)
		} else {
			c.Token = token // use the fresh token for this call
			var keyResp map[string]string
			if err := c.JSON("POST", "/api/v1/auth/register-key",
				map[string]string{"publicKey": pubKey}, &keyResp); err != nil {
				fmt.Fprintf(os.Stderr, "warning: key registration failed: %v\n", err)
			} else {
				fmt.Println(style.OK(fmt.Sprintf("CLI key registered (fingerprint: %s)", keyResp["fingerprint"])))
			}
		}

		fmt.Println(style.OK(fmt.Sprintf("Logged in as %s", style.Bold(email))))
		return nil
	},
}

var authLogoutCmd = &cobra.Command{
	Use:   "logout",
	Short: "Clear the stored authentication token",
	RunE: func(cmd *cobra.Command, args []string) error {
		cfg.Token = ""
		if err := cfg.Save(); err != nil {
			return fmt.Errorf("failed to save config: %w", err)
		}
		fmt.Println(style.OK("Logged out."))
		return nil
	},
}

var authStatusCmd = &cobra.Command{
	Use:   "status",
	Short: "Check if the current token is valid",
	RunE: func(cmd *cobra.Command, args []string) error {
		if cfg.Token == "" {
			fmt.Println(style.Warn("Not logged in."))
			return nil
		}
		c := newClient()
		var resp map[string]any
		if err := c.JSON("GET", "/api/v1/auth/validate", nil, &resp); err != nil {
			return err
		}
		if valid, _ := resp["valid"].(bool); valid {
			fmt.Println(style.OK(fmt.Sprintf("Logged in as %s", style.Bold(fmt.Sprintf("%v", resp["email"])))))
			if fp, err := identity.PublicKeyBase64(); err == nil {
				fmt.Printf("%s %s…\n", style.Dim("CLI key fingerprint:"), fp[:8])
			}
		} else {
			fmt.Println(style.Warn("Token is invalid or expired. Run: agent-cli auth login"))
		}
		return nil
	},
}

var authConfigCmd = &cobra.Command{
	Use:   "config",
	Short: "Show or set the server URL and file-opening policy",
	RunE: func(cmd *cobra.Command, args []string) error {
		url, _ := cmd.Flags().GetString("url")
		if cmd.Flags().Changed("open-files") {
			mode, _ := cmd.Flags().GetString("open-files")
			if mode != "ask" && mode != "allow" && mode != "never" {
				return fmt.Errorf("--open-files must be ask, allow or never")
			}
			cfg.OpenFiles = mode
			if url != "" {
				cfg.Server = url
			}
			if err := cfg.Save(); err != nil {
				return err
			}
			fmt.Printf("Opening files in external apps: %s\n", mode)
			if url != "" {
				fmt.Printf("Server set to: %s\n", url)
			}
			return nil
		}
		if url != "" {
			cfg.Server = url
			if err := cfg.Save(); err != nil {
				return err
			}
			fmt.Printf("Server set to: %s\n", url)
			return nil
		}
		fmt.Printf("Server: %s\n", cfg.Server)
		if cfg.Token != "" {
			fmt.Println("Token:  (set)")
		} else {
			fmt.Println("Token:  (not set)")
		}
		fmt.Printf("Open files in external apps: %s\n", cfg.OpenFilesMode())
		return nil
	},
}

func init() {
	authConfigCmd.Flags().String("url", "", "Set the API server URL")
	authConfigCmd.Flags().String("open-files", "", "Let the TUI open files in external apps: ask, allow or never")

	authCmd.AddCommand(authLoginCmd)
	authCmd.AddCommand(authLogoutCmd)
	authCmd.AddCommand(authStatusCmd)
	authCmd.AddCommand(authConfigCmd)

	rootCmd.AddCommand(authCmd)
}
