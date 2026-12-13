package cmd

import (
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"text/tabwriter"

	"github.com/spf13/cobra"

	"agent-cli/internal/style"
)

// ── Shared with me ────────────────────────────────────────────────────────────

var travelSharedCmd = &cobra.Command{
	Use:   "shared",
	Short: "List trips other users have shared with you",
	RunE: func(cmd *cobra.Command, args []string) error {
		c := newClient()
		var items []map[string]any
		if err := c.JSON("GET", "/api/v1/travel/shared", nil, &items); err != nil {
			return err
		}
		if len(items) == 0 {
			fmt.Println("No trips have been shared with you.")
			return nil
		}
		w := tabwriter.NewWriter(os.Stdout, 0, 0, 2, ' ', 0)
		fmt.Fprintln(w, style.Header("ID\tTITLE\tSTART\tEND\tOWNER\tPERMISSION\tSECTIONS"))
		for _, r := range items {
			fmt.Fprintf(w, "%s\t%s\t%s\t%s\t%s\t%s\t%s\n",
				str(r, "id"), style.Bold(str(r, "title")), str(r, "startDate"), str(r, "endDate"),
				str(r, "ownerEmail"), str(r, "permission"), sections(r))
		}
		w.Flush()
		return nil
	},
}

var travelLeaveCmd = &cobra.Command{
	Use:   "leave [trip]",
	Short: "Remove a trip someone shared with you from your list",
	Args:  cobra.MaximumNArgs(1),
	RunE: func(cmd *cobra.Command, args []string) error {
		trip, err := resolveID(tripPicker(), argAt(args, 0))
		if err != nil {
			return err
		}
		if err := newClient().JSON("DELETE", "/api/v1/travel/"+trip+"/membership", nil, nil); err != nil {
			return err
		}
		fmt.Println(style.OK("Left trip " + trip + "."))
		return nil
	},
}

// ── Shares (owner) ────────────────────────────────────────────────────────────

var travelShareCmd = &cobra.Command{Use: "share", Short: "Manage who a trip you own is shared with"}

var travelShareListCmd = &cobra.Command{
	Use:   "list [trip]",
	Short: "List who a trip is shared with",
	Args:  cobra.MaximumNArgs(1),
	RunE: func(cmd *cobra.Command, args []string) error {
		trip, err := resolveID(tripPicker(), argAt(args, 0))
		if err != nil {
			return err
		}
		var items []map[string]any
		if err := newClient().JSON("GET", "/api/v1/travel/"+trip+"/shares", nil, &items); err != nil {
			return err
		}
		if len(items) == 0 {
			fmt.Println("This trip isn't shared with anyone.")
			return nil
		}
		w := tabwriter.NewWriter(os.Stdout, 0, 0, 2, ' ', 0)
		fmt.Fprintln(w, style.Header("SHARE ID\tEMAIL\tPERMISSION\tSECTIONS"))
		for _, s := range items {
			fmt.Fprintf(w, "%s\t%s\t%s\t%s\n", str(s, "id"), str(s, "granteeEmail"), str(s, "permission"), sections(s))
		}
		w.Flush()
		return nil
	},
}

var travelShareAddCmd = &cobra.Command{
	Use:   "add <trip> <email>",
	Short: "Share a trip with a registered user (or update their access)",
	Long: "Share a trip with a registered user. Basic info and flights are always visible;\n" +
		"expenses, memories and files are opt-in.\n\nExample:\n" +
		"  agent-cli travel share add \"Japan Trip\" friend@example.com --permission WRITE --expense --files",
	Args: cobra.ExactArgs(2),
	RunE: func(cmd *cobra.Command, args []string) error {
		trip, err := resolveID(tripPicker(), args[0])
		if err != nil {
			return err
		}
		perm, _ := cmd.Flags().GetString("permission")
		body := map[string]any{"email": args[1], "permission": strings.ToUpper(perm)}
		for _, k := range []string{"expense", "memories", "files"} {
			v, _ := cmd.Flags().GetBool(k)
			body[k] = v
		}
		var result map[string]any
		if err := newClient().JSON("POST", "/api/v1/travel/"+trip+"/shares", body, &result); err != nil {
			return err
		}
		fmt.Println(style.OK(fmt.Sprintf("Shared with %s (%s; %s).", str(result, "granteeEmail"), str(result, "permission"), sections(result))))
		return nil
	},
}

var travelShareUpdateCmd = &cobra.Command{
	Use:   "update [trip] [person]",
	Short: "Change a share's permission or sections",
	Long: "Change a share's permission or sections; only the flags you pass change.\n\nExample:\n" +
		"  agent-cli travel share update \"Japan Trip\" friend@example.com --permission READ --files=false",
	Args: cobra.MaximumNArgs(2),
	RunE: func(cmd *cobra.Command, args []string) error {
		trip, err := resolveID(tripPicker(), argAt(args, 0))
		if err != nil {
			return err
		}
		share, err := resolveID(sharePicker(trip), argAt(args, 1))
		if err != nil {
			return err
		}
		body := map[string]any{}
		if cmd.Flags().Changed("permission") {
			perm, _ := cmd.Flags().GetString("permission")
			body["permission"] = strings.ToUpper(perm)
		}
		for _, k := range []string{"expense", "memories", "files"} {
			if cmd.Flags().Changed(k) {
				v, _ := cmd.Flags().GetBool(k)
				body[k] = v
			}
		}
		if len(body) == 0 {
			return fmt.Errorf("nothing to update: pass --permission, --expense, --memories or --files")
		}
		var result map[string]any
		if err := newClient().JSON("PATCH", "/api/v1/travel/"+trip+"/shares/"+share, body, &result); err != nil {
			return err
		}
		fmt.Println(style.OK(fmt.Sprintf("Updated %s (%s; %s).", str(result, "granteeEmail"), str(result, "permission"), sections(result))))
		return nil
	},
}

var travelShareRemoveCmd = &cobra.Command{
	Use:   "remove [trip] [person]",
	Short: "Stop sharing a trip with someone",
	Args:  cobra.MaximumNArgs(2),
	RunE: func(cmd *cobra.Command, args []string) error {
		trip, err := resolveID(tripPicker(), argAt(args, 0))
		if err != nil {
			return err
		}
		share, err := resolveID(sharePicker(trip), argAt(args, 1))
		if err != nil {
			return err
		}
		if err := newClient().JSON("DELETE", "/api/v1/travel/"+trip+"/shares/"+share, nil, nil); err != nil {
			return err
		}
		fmt.Println(style.OK("Share removed."))
		return nil
	},
}

// ── Expenses ──────────────────────────────────────────────────────────────────

var travelExpensesCmd = &cobra.Command{
	Use:   "expenses [trip]",
	Short: "Show a trip's expenses (works for shared trips with the expense section)",
	Args:  cobra.MaximumNArgs(1),
	RunE: func(cmd *cobra.Command, args []string) error {
		trip, err := resolveID(tripPicker(), argAt(args, 0))
		if err != nil {
			return err
		}
		var items []any
		if err := newClient().JSON("GET", "/api/v1/travel/"+trip+"/expenses", nil, &items); err != nil {
			return err
		}
		if asJSON, _ := cmd.Flags().GetBool("json"); asJSON {
			printJSON(items)
			return nil
		}
		printExpenses(items)
		return nil
	},
}

// printExpenses renders v2 expense data ([{__v:2, itemExpenses, dateExpenses, ...}])
// or the legacy flat list ([{category, amount, currency}]).
func printExpenses(items []any) {
	if len(items) == 0 {
		fmt.Println("No expenses.")
		return
	}
	w := tabwriter.NewWriter(os.Stdout, 0, 0, 2, ' ', 0)
	if v2 := expenseV2(items); v2 != nil {
		fmt.Fprintln(w, style.Header("DATE\tITEM\tAMOUNTS\tCASHBACK\tCARDS"))
		rows := 0
		row := func(date string, e map[string]any) {
			cards, _ := e["creditCards"].([]any)
			cs := make([]string, 0, len(cards))
			for _, c := range cards {
				cs = append(cs, fmt.Sprint(c))
			}
			cashback := "—"
			if v, _ := e["cashback"].(float64); v != 0 {
				cashback = num(v)
			}
			fmt.Fprintf(w, "%s\t%s\t%s\t%s\t%s\n", date, str(e, "name"),
				amountsString(e["amounts"]), cashback, orDash(strings.Join(cs, ", ")))
			rows++
		}
		for _, e := range asMaps(v2["itemExpenses"]) {
			row("(trip)", e)
		}
		for _, g := range asMaps(v2["dateExpenses"]) {
			for _, e := range asMaps(g["entries"]) {
				row(str(g, "date"), e)
			}
		}
		w.Flush()
		if rows == 0 {
			fmt.Println("No expenses.")
			return
		}
		fmt.Println(style.Dim("Total: " + expenseTotals(items)))
		return
	}
	fmt.Fprintln(w, style.Header("CATEGORY\tAMOUNT\tCURRENCY"))
	for _, e := range asMaps(items) {
		fmt.Fprintf(w, "%s\t%s\t%s\n", str(e, "category"), num(e["amount"]), str(e, "currency"))
	}
	w.Flush()
	fmt.Println(style.Dim("Total: " + expenseTotals(items)))
}

func expenseV2(items []any) map[string]any {
	if len(items) == 0 {
		return nil
	}
	m, ok := items[0].(map[string]any)
	if !ok {
		return nil
	}
	if v, _ := m["__v"].(float64); v == 2 {
		return m
	}
	return nil
}

func asMaps(v any) []map[string]any {
	arr, _ := v.([]any)
	out := make([]map[string]any, 0, len(arr))
	for _, x := range arr {
		if m, ok := x.(map[string]any); ok {
			out = append(out, m)
		}
	}
	return out
}

func amountsString(v any) string {
	m, _ := v.(map[string]any)
	parts := make([]string, 0, len(m))
	for cur, amt := range m {
		parts = append(parts, num(amt)+" "+cur)
	}
	sort.Strings(parts)
	return orDash(strings.Join(parts, ", "))
}

// ── Flights ───────────────────────────────────────────────────────────────────

var travelFlightsCmd = &cobra.Command{Use: "flights", Short: "View and refresh flight details for a trip"}

var travelFlightsListCmd = &cobra.Command{
	Use:   "list [trip]",
	Short: "List a trip's flights with looked-up details",
	Args:  cobra.MaximumNArgs(1),
	RunE: func(cmd *cobra.Command, args []string) error {
		trip, err := resolveID(tripPicker(), argAt(args, 0))
		if err != nil {
			return err
		}
		var items []map[string]any
		if err := newClient().JSON("GET", "/api/v1/travel/"+trip+"/flights", nil, &items); err != nil {
			return err
		}
		if len(items) == 0 {
			fmt.Println("No flights on this trip.")
			return nil
		}
		w := tabwriter.NewWriter(os.Stdout, 0, 0, 2, ' ', 0)
		fmt.Fprintln(w, style.Header("FLIGHT ID\tFLIGHT\tDATE\tSTATUS\tFROM\tDEPARTS\tTO\tARRIVES"))
		for _, f := range items {
			d, _ := f["details"].(map[string]any)
			dep, _ := d["departure"].(map[string]any)
			arr, _ := d["arrival"].(map[string]any)
			status := str(f, "status")
			if s := str(d, "status"); s != "" {
				status = s
			}
			if b, _ := f["refreshing"].(bool); b {
				status = style.Yellow("refreshing…")
			}
			date := str(f, "flightDate")
			if b, _ := f["dateAssumed"].(bool); b {
				date += "?"
			}
			fmt.Fprintf(w, "%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n",
				str(f, "id"), style.Bold(str(f, "flightNumber")), date, orDash(status),
				orDash(str(dep, "iata")), orDash(bestTime(dep)), orDash(str(arr, "iata")), orDash(bestTime(arr)))
		}
		w.Flush()
		return nil
	},
}

var travelFlightsRefreshCmd = &cobra.Command{
	Use:   "refresh [trip] [flight]",
	Short: "Start a background lookup of a flight's latest details (uses API quota)",
	Args:  cobra.MaximumNArgs(2),
	RunE: func(cmd *cobra.Command, args []string) error {
		trip, err := resolveID(tripPicker(), argAt(args, 0))
		if err != nil {
			return err
		}
		flight, err := resolveID(flightPicker(trip), argAt(args, 1))
		if err != nil {
			return err
		}
		if err := newClient().JSON("POST", "/api/v1/travel/"+trip+"/flights/"+flight+"/refresh", nil, nil); err != nil {
			return err
		}
		fmt.Println(style.OK("Refresh started. Check back with: agent-cli travel flights list"))
		return nil
	},
}

// ── Files ─────────────────────────────────────────────────────────────────────

var travelFilesCmd = &cobra.Command{Use: "files", Short: "Manage files attached to a trip"}

var travelFilesListCmd = &cobra.Command{
	Use:   "list [trip]",
	Short: "List a trip's files",
	Args:  cobra.MaximumNArgs(1),
	RunE: func(cmd *cobra.Command, args []string) error {
		trip, err := resolveID(tripPicker(), argAt(args, 0))
		if err != nil {
			return err
		}
		var items []map[string]any
		if err := newClient().JSON("GET", "/api/v1/travel/"+trip+"/files", nil, &items); err != nil {
			return err
		}
		if len(items) == 0 {
			fmt.Println("No files on this trip.")
			return nil
		}
		w := tabwriter.NewWriter(os.Stdout, 0, 0, 2, ' ', 0)
		fmt.Fprintln(w, style.Header("FILE ID\tNAME\tCATEGORY\tTYPE\tSIZE\tADDED"))
		for _, f := range items {
			size, _ := f["sizeBytes"].(float64)
			fmt.Fprintf(w, "%s\t%s\t%s\t%s\t%s\t%s\n",
				str(f, "id"), style.Bold(str(f, "filename")), orDash(str(f, "category")),
				str(f, "fileType"), humanSize(size), str(f, "createdAt"))
		}
		w.Flush()
		return nil
	},
}

var travelFilesCategoriesCmd = &cobra.Command{
	Use:   "categories",
	Short: "List the file categories you've used",
	RunE: func(cmd *cobra.Command, args []string) error {
		var items []string
		if err := newClient().JSON("GET", "/api/v1/travel/file-categories", nil, &items); err != nil {
			return err
		}
		if len(items) == 0 {
			fmt.Println("No categories yet.")
			return nil
		}
		for _, c := range items {
			fmt.Println(c)
		}
		return nil
	},
}

var travelFilesUploadCmd = &cobra.Command{
	Use:   "upload <trip> <path>",
	Short: "Upload a PDF, HTML, Markdown or TXT file (max 8 MB)",
	Args:  cobra.ExactArgs(2),
	RunE: func(cmd *cobra.Command, args []string) error {
		trip, err := resolveID(tripPicker(), args[0])
		if err != nil {
			return err
		}
		category, _ := cmd.Flags().GetString("category")
		var result map[string]any
		err = newClient().Upload("/api/v1/travel/"+trip+"/files", "file", args[1],
			map[string]string{"category": category}, &result)
		if err != nil {
			return err
		}
		fmt.Println(style.OK(fmt.Sprintf("Uploaded %s (id %s).", str(result, "filename"), str(result, "id"))))
		return nil
	},
}

var travelFilesDownloadCmd = &cobra.Command{
	Use:   "download [trip] [file]",
	Short: "Download a file's contents",
	Long:  "Download a file's contents. Writes to --out, or to stdout when --out is \"-\".",
	Args:  cobra.MaximumNArgs(2),
	RunE: func(cmd *cobra.Command, args []string) error {
		trip, err := resolveID(tripPicker(), argAt(args, 0))
		if err != nil {
			return err
		}
		file, err := resolve(filePicker(trip), argAt(args, 1))
		if err != nil {
			return err
		}
		out, _ := cmd.Flags().GetString("out")
		status, data, err := newClient().Raw("GET", "/api/v1/travel/"+trip+"/files/"+str(file, "id")+"/content", nil)
		if err != nil {
			return err
		}
		if status == 401 {
			return fmt.Errorf("unauthorized — run: agent-cli auth login")
		}
		if status >= 400 {
			return fmt.Errorf("HTTP %d: %s", status, string(data))
		}
		if out == "-" {
			_, err = os.Stdout.Write(data)
			return err
		}
		flags := os.O_WRONLY | os.O_CREATE | os.O_TRUNC
		if out == "" {
			// A name chosen by the server never overwrites an existing file.
			out = safeBase(str(file, "filename"))
			flags = os.O_WRONLY | os.O_CREATE | os.O_EXCL
		}
		f, err := os.OpenFile(filepath.Clean(out), flags, 0o600)
		if os.IsExist(err) {
			return fmt.Errorf("%s already exists; choose a path with -o", out)
		}
		if err != nil {
			return err
		}
		if _, err := f.Write(data); err != nil {
			f.Close()
			return err
		}
		if err := f.Close(); err != nil {
			return err
		}
		fmt.Fprintln(os.Stderr, style.OK(fmt.Sprintf("Saved %s (%s).", out, humanSize(float64(len(data))))))
		return nil
	},
}

var travelFilesUpdateCmd = &cobra.Command{
	Use:   "update [trip] [file]",
	Short: "Rename a file or change its category",
	Args:  cobra.MaximumNArgs(2),
	RunE: func(cmd *cobra.Command, args []string) error {
		trip, err := resolveID(tripPicker(), argAt(args, 0))
		if err != nil {
			return err
		}
		file, err := resolveID(filePicker(trip), argAt(args, 1))
		if err != nil {
			return err
		}
		body := map[string]any{}
		if cmd.Flags().Changed("name") {
			v, _ := cmd.Flags().GetString("name")
			body["filename"] = v
		}
		if cmd.Flags().Changed("category") {
			v, _ := cmd.Flags().GetString("category")
			body["category"] = v
		}
		if len(body) == 0 {
			return fmt.Errorf("nothing to update: pass --name or --category")
		}
		var result map[string]any
		if err := newClient().JSON("PATCH", "/api/v1/travel/"+trip+"/files/"+file, body, &result); err != nil {
			return err
		}
		fmt.Println(style.OK(fmt.Sprintf("Updated %s.", str(result, "filename"))))
		return nil
	},
}

var travelFilesDeleteCmd = &cobra.Command{
	Use:   "delete [trip] [file]",
	Short: "Delete a file from a trip",
	Args:  cobra.MaximumNArgs(2),
	RunE: func(cmd *cobra.Command, args []string) error {
		trip, err := resolveID(tripPicker(), argAt(args, 0))
		if err != nil {
			return err
		}
		file, err := resolveID(filePicker(trip), argAt(args, 1))
		if err != nil {
			return err
		}
		if err := newClient().JSON("DELETE", "/api/v1/travel/"+trip+"/files/"+file, nil, nil); err != nil {
			return err
		}
		fmt.Println(style.OK("File deleted."))
		return nil
	},
}

// ── Helpers ───────────────────────────────────────────────────────────────────

func sections(m map[string]any) string {
	var on []string
	for _, k := range []string{"expense", "memories", "files"} {
		if b, _ := m[k].(bool); b {
			on = append(on, k)
		}
	}
	if len(on) == 0 {
		return "basic only"
	}
	return "basic+" + strings.Join(on, "+")
}

func bestTime(m map[string]any) string {
	if t := str(m, "estimated"); t != "" {
		return t
	}
	return str(m, "scheduled")
}

func orDash(s string) string {
	if s == "" {
		return "—"
	}
	return s
}

func humanSize(b float64) string {
	switch {
	case b >= 1<<20:
		return fmt.Sprintf("%.1f MB", b/(1<<20))
	case b >= 1<<10:
		return fmt.Sprintf("%.1f KB", b/(1<<10))
	default:
		return fmt.Sprintf("%.0f B", b)
	}
}

func init() {
	for _, c := range []*cobra.Command{travelShareAddCmd, travelShareUpdateCmd} {
		c.Flags().Bool("expense", false, "share the expenses section")
		c.Flags().Bool("memories", false, "share the memories (photo album) section")
		c.Flags().Bool("files", false, "share the files section")
	}
	travelShareAddCmd.Flags().String("permission", "READ", "READ or WRITE")
	travelShareUpdateCmd.Flags().String("permission", "", "READ or WRITE")

	travelExpensesCmd.Flags().Bool("json", false, "print the raw expense JSON")
	travelFilesUploadCmd.Flags().String("category", "", "optional category label")
	travelFilesUpdateCmd.Flags().String("name", "", "new filename")
	travelFilesUpdateCmd.Flags().String("category", "", "new category (empty clears it)")
	travelFilesDownloadCmd.Flags().StringP("out", "o", "", "output path (default: the file name; \"-\" for stdout)")

	travelShareCmd.AddCommand(travelShareListCmd, travelShareAddCmd, travelShareUpdateCmd, travelShareRemoveCmd)
	travelFlightsCmd.AddCommand(travelFlightsListCmd, travelFlightsRefreshCmd)
	travelFilesCmd.AddCommand(travelFilesListCmd, travelFilesCategoriesCmd, travelFilesUploadCmd,
		travelFilesDownloadCmd, travelFilesUpdateCmd, travelFilesDeleteCmd)

	travelCmd.AddCommand(travelSharedCmd, travelLeaveCmd, travelShareCmd, travelExpensesCmd,
		travelFlightsCmd, travelFilesCmd)
}

// safeBase reduces a server-supplied filename to a plain name in the current folder.
func safeBase(name string) string {
	name = filepath.Base(strings.ReplaceAll(name, "\\", "/"))
	if name == "." || name == "/" || name == ".." || name == "" {
		return "download"
	}
	return name
}
