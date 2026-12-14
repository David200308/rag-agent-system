package tui

import (
	"fmt"
	"math"
	"sort"
	"strings"

	"github.com/charmbracelet/lipgloss"
)

// Same series colors as the web app's SalaryLineChart.
var (
	stIncome  = lipgloss.NewStyle().Foreground(lipgloss.Color("#3b82f6"))
	stExpense = lipgloss.NewStyle().Foreground(lipgloss.Color("#f97316"))
)

type salaryPoint struct {
	year, month     int
	income, expense float64
	currency        string
}

func salaryPoints(rows []Row) []salaryPoint {
	pts := make([]salaryPoint, 0, len(rows))
	for _, r := range rows {
		f := func(k string) float64 { v, _ := r.Data[k].(float64); return v }
		pts = append(pts, salaryPoint{
			year: int(f("year")), month: int(f("month")),
			income: f("salary") + f("bonus"), expense: f("totalExpense"),
			currency: str(r.Data, "currency"),
		})
	}
	sort.Slice(pts, func(i, j int) bool {
		if pts[i].year != pts[j].year {
			return pts[i].year < pts[j].year
		}
		return pts[i].month < pts[j].month
	})
	return pts
}

func compactNum(v float64) string {
	switch {
	case v >= 1_000_000:
		return fmt.Sprintf("%.1fM", v/1_000_000)
	case v >= 1_000:
		return fmt.Sprintf("%.0fK", v/1_000)
	default:
		return fmt.Sprintf("%.0f", v)
	}
}

func groupedNum(v float64) string {
	s := fmt.Sprintf("%.2f", v)
	intPart, frac := s[:len(s)-3], s[len(s)-3:]
	var b strings.Builder
	for i, c := range intPart {
		if i > 0 && (len(intPart)-i)%3 == 0 {
			b.WriteByte(',')
		}
		b.WriteRune(c)
	}
	return b.String() + frac
}

// salaryChart is the full-screen chart (the c key on the Salary list).
func salaryChart(rows []Row) *ViewerScreen {
	pts := salaryPoints(rows)
	v := newViewer("Salary chart", nil, func(_ any, w int) string { return renderSalaryChart(pts, w, 14) })
	v.loaded = true
	return v
}

// renderSalaryChart draws monthly Salary+Bonus vs Total Expense as paired
// vertical bars (eighth-block precision) that are `height` rows tall; the
// newest months are kept when the width runs out.
func renderSalaryChart(pts []salaryPoint, w, height int) string {
	var b strings.Builder
	if len(pts) == 0 {
		return stDim.Render("No salary records to chart.")
	}

	var totIn, totEx float64
	currencies := map[string]bool{}
	for _, p := range pts {
		totIn += p.income
		totEx += p.expense
		currencies[p.currency] = true
	}
	cur := pts[0].currency
	fmt.Fprintf(&b, "%s %s %s     %s %s %s\n",
		stBold.Render("Total Salary & Bonus:"), stIncome.Render(groupedNum(totIn)), cur,
		stBold.Render("Total Expense:"), stExpense.Render(groupedNum(totEx)), cur)
	if len(currencies) > 1 {
		b.WriteString(stYellow.Render("Records use more than one currency; amounts are not converted.") + "\n")
	}
	b.WriteString("\n")

	const axisW = 7 // "  999K ┤"
	const slot = 3  // income bar, expense bar, gap
	fit := max((w-axisW-1)/slot, 1)
	shown := pts
	if len(shown) > fit {
		shown = shown[len(shown)-fit:]
	}

	maxV := 1.0
	for _, p := range shown {
		maxV = math.Max(maxV, math.Max(p.income, p.expense))
	}
	maxV *= 1.1

	blocks := []rune(" ▁▂▃▄▅▆▇█")
	cell := func(v float64, row int) string {
		eighths := int(math.Round(v / maxV * float64(height) * 8))
		filled := eighths - row*8
		switch {
		case filled >= 8:
			return "█"
		case filled <= 0:
			return " "
		default:
			return string(blocks[filled])
		}
	}

	for row := height - 1; row >= 0; row-- {
		label := ""
		if row%max(height/4, 1) == 0 {
			label = compactNum(maxV * float64(row+1) / float64(height))
		}
		fmt.Fprintf(&b, "%6s %s", label, stDim.Render("┤"))
		for _, p := range shown {
			b.WriteString(stIncome.Render(cell(p.income, row)))
			b.WriteString(stExpense.Render(cell(p.expense, row)))
			b.WriteString(" ")
		}
		b.WriteString("\n")
	}
	b.WriteString(strings.Repeat(" ", axisW-1) + stDim.Render("└"+strings.Repeat("─", len(shown)*slot)) + "\n")

	// X labels ("YY/MM"), spaced so they never overlap.
	every := int(math.Ceil(6.0 / slot))
	axis := []rune(strings.Repeat(" ", len(shown)*slot+6))
	for i, p := range shown {
		if i%every != 0 {
			continue
		}
		copy(axis[i*slot:], []rune(fmt.Sprintf("%02d/%02d", p.year%100, p.month)))
	}
	b.WriteString(strings.Repeat(" ", axisW) + stDim.Render(strings.TrimRight(string(axis), " ")) + "\n\n")

	fmt.Fprintf(&b, "%s Salary + Bonus   %s Total Expense", stIncome.Render("██"), stExpense.Render("██"))
	if len(shown) < len(pts) {
		fmt.Fprintf(&b, "   %s", stDim.Render(fmt.Sprintf("(latest %d of %d months — widen the window for more)", len(shown), len(pts))))
	}
	return b.String()
}
