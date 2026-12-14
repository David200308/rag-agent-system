package cmd

import (
	"fmt"
	"os"
	"text/tabwriter"

	"github.com/spf13/cobra"

	"agent-cli/internal/style"
)

var workflowCmd = &cobra.Command{
	Use:     "workflow",
	Short:   "View workflows and run history",
	Aliases: []string{"wf"},
}

var wfListCmd = &cobra.Command{
	Use:   "list",
	Short: "List your workflows",
	RunE: func(cmd *cobra.Command, args []string) error {
		c := newClient()
		var workflows []map[string]any
		if err := c.JSON("GET", "/api/v1/workflow", nil, &workflows); err != nil {
			return err
		}
		if len(workflows) == 0 {
			fmt.Println("No workflows found.")
			return nil
		}
		w := tabwriter.NewWriter(os.Stdout, 0, 0, 2, ' ', 0)
		fmt.Fprintln(w, style.Header("ID\tNAME\tPATTERN\tCREATED"))
		for _, wf := range workflows {
			id, name, pattern, createdAt := str(wf, "id"), str(wf, "name"), str(wf, "agentPattern"), str(wf, "createdAt")
			fmt.Fprintf(w, "%s\t%s\t%s\t%s\n", id, name, pattern, createdAt)
		}
		w.Flush()
		return nil
	},
}

var wfGetCmd = &cobra.Command{
	Use:   "get [workflow]",
	Short: "Get a workflow and its agents",
	Args:  cobra.MaximumNArgs(1),
	RunE: func(cmd *cobra.Command, args []string) error {
		id, err := resolveID(workflowPicker(), argAt(args, 0))
		if err != nil {
			return err
		}
		c := newClient()
		var wf map[string]any
		if err := c.JSON("GET", "/api/v1/workflow/"+id, nil, &wf); err != nil {
			return err
		}
		printJSON(wf)

		var agents []map[string]any
		if err := c.JSON("GET", "/api/v1/workflow/"+id+"/agents", nil, &agents); err != nil {
			return err
		}
		if len(agents) == 0 {
			return nil
		}
		fmt.Println(style.Bold("\nAgents:"))
		w := tabwriter.NewWriter(os.Stdout, 0, 0, 2, ' ', 0)
		fmt.Fprintln(w, style.Header("  ID\tNAME\tROLE"))
		for _, a := range agents {
			id := fmt.Sprintf("%v", a["id"])
			name, role := str(a, "name"), str(a, "role")
			fmt.Fprintf(w, "  %s\t%s\t%s\n", id, name, role)
		}
		w.Flush()
		return nil
	},
}

var wfDeleteCmd = &cobra.Command{
	Use:   "delete [workflow]",
	Short: "Delete a workflow",
	Args:  cobra.MaximumNArgs(1),
	RunE: func(cmd *cobra.Command, args []string) error {
		id, err := resolveID(workflowPicker(), argAt(args, 0))
		if err != nil {
			return err
		}
		c := newClient()
		if err := c.JSON("DELETE", "/api/v1/workflow/"+id, nil, nil); err != nil {
			return err
		}
		fmt.Println(style.OK(fmt.Sprintf("Workflow %s deleted.", id)))
		return nil
	},
}

var wfRunsCmd = &cobra.Command{
	Use:   "runs [workflow]",
	Short: "List runs for a workflow",
	Args:  cobra.MaximumNArgs(1),
	RunE: func(cmd *cobra.Command, args []string) error {
		id, err := resolveID(workflowPicker(), argAt(args, 0))
		if err != nil {
			return err
		}
		c := newClient()
		// The endpoint returns a Spring Page, not a bare array.
		var page struct {
			Content []map[string]any `json:"content"`
		}
		if err := c.JSON("GET", "/api/v1/workflow/"+id+"/runs?size=50", nil, &page); err != nil {
			return err
		}
		runs := page.Content
		if len(runs) == 0 {
			fmt.Println("No runs found.")
			return nil
		}
		w := tabwriter.NewWriter(os.Stdout, 0, 0, 2, ' ', 0)
		fmt.Fprintln(w, style.Header("RUN ID\tSTATUS\tSTARTED\tINPUT"))
		for _, r := range runs {
			runID, status, startedAt, input := str(r, "id"), str(r, "status"), str(r, "startedAt"), str(r, "userInput")
			if len(input) > 40 {
				input = input[:40] + "…"
			}
			fmt.Fprintf(w, "%s\t%s\t%s\t%s\n", runID, style.Status(status), startedAt, input)
		}
		w.Flush()
		return nil
	},
}

var wfRunCmd = &cobra.Command{
	Use:   "run",
	Short: "Manage individual workflow runs",
}

var wfRunStopCmd = &cobra.Command{
	Use:   "stop [run-id]",
	Short: "Stop a running (or pending) workflow run",
	Args:  cobra.MaximumNArgs(1),
	RunE: func(cmd *cobra.Command, args []string) error {
		id, err := resolveRun(argAt(args, 0))
		if err != nil {
			return err
		}
		c := newClient()
		if err := c.JSON("POST", "/api/v1/workflow/runs/"+id+"/stop", nil, nil); err != nil {
			return err
		}
		fmt.Println(style.OK(fmt.Sprintf("Run %s stopped.", id)))
		return nil
	},
}

var wfRunDeleteCmd = &cobra.Command{
	Use:   "delete [run-id]",
	Short: "Delete a run and its logs (stops it first if still active)",
	Args:  cobra.MaximumNArgs(1),
	RunE: func(cmd *cobra.Command, args []string) error {
		id, err := resolveRun(argAt(args, 0))
		if err != nil {
			return err
		}
		c := newClient()
		if err := c.JSON("DELETE", "/api/v1/workflow/runs/"+id, nil, nil); err != nil {
			return err
		}
		fmt.Println(style.OK(fmt.Sprintf("Run %s deleted.", id)))
		return nil
	},
}

var wfLogsCmd = &cobra.Command{
	Use:   "logs [run-id]",
	Short: "Get logs for a workflow run",
	Args:  cobra.MaximumNArgs(1),
	RunE: func(cmd *cobra.Command, args []string) error {
		id, err := resolveRun(argAt(args, 0))
		if err != nil {
			return err
		}
		c := newClient()
		var logs []map[string]any
		if err := c.JSON("GET", "/api/v1/workflow/runs/"+id+"/logs", nil, &logs); err != nil {
			return err
		}
		if len(logs) == 0 {
			fmt.Println("No logs found.")
			return nil
		}
		for _, l := range logs {
			ts, agent, logType, content := str(l, "createdAt"), str(l, "agentName"), str(l, "logType"), str(l, "content")
			if agent != "" {
				fmt.Printf("%s %s [%s] %s\n", style.Dim("["+ts+"]"), style.Cyan("["+agent+"]"), style.LogType(logType), content)
			} else {
				fmt.Printf("%s [%s] %s\n", style.Dim("["+ts+"]"), style.LogType(logType), content)
			}
		}
		return nil
	},
}

func init() {
	workflowCmd.AddCommand(wfListCmd)
	workflowCmd.AddCommand(wfGetCmd)
	workflowCmd.AddCommand(wfDeleteCmd)
	workflowCmd.AddCommand(wfRunsCmd)
	workflowCmd.AddCommand(wfLogsCmd)

	wfRunCmd.AddCommand(wfRunStopCmd)
	wfRunCmd.AddCommand(wfRunDeleteCmd)
	workflowCmd.AddCommand(wfRunCmd)

	rootCmd.AddCommand(workflowCmd)
}
