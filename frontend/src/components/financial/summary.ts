import type {
  CashDeposit,
  CryptoInvestment,
  Currency,
  FutureInvestment,
  StockInvestment,
} from "@/types/financial";

type Valued = { convertedCurrentValue?: number | null; convertedInvestAmount: number };

export interface SummaryItem {
  label: string;
  value: number;
  pnlPercent: number | null;
  pnlAmount: number | null;
  share: number;
  usdValue: number | null;
  usdLabel?: string;
}

const sum = <T,>(rows: T[], pick: (row: T) => number) => rows.reduce((s, r) => s + pick(r), 0);

/** Current value when priced, otherwise what was invested. */
export const currentOrInvested = (row: Valued) => row.convertedCurrentValue ?? row.convertedInvestAmount ?? 0;

/** Converts an amount in `currency` to USD; null when no rate is known. */
export function toUsd(amount: number, currency: Currency, fxRates: Record<string, number>): number | null {
  if (currency === "USD") return amount;
  const rate = fxRates[currency];
  if (!rate) return null;
  return amount / rate;
}

/** Like toUsd, but null when the amount is already in USD (no extra line to show). */
function usdEquivalent(amount: number, currency: Currency, fxRates: Record<string, number>): number | null {
  if (currency === "USD") return null;
  return toUsd(amount, currency, fxRates);
}

function shareOf(value: number, grandTotal: number): number {
  if (grandTotal <= 0) return 0;
  return value / grandTotal * 100;
}

function pnlAmountOf(pnlPercent: number | null, total: number, invested: number): number | null {
  if (pnlPercent == null) return null;
  return total - invested;
}

/** P&L% of the whole group, from its total value against what was invested. */
function groupPnlPercent(rows: { pnlPercent?: number | null }[], total: number, invested: number): number | null {
  if (invested <= 0 || !rows.some((r) => r.pnlPercent != null)) return null;
  return (total - invested) / invested * 100;
}

// Leveraged (Hyperliquid) rows have a pnlPercent based on entry-margin ROE, not on
// convertedCurrentValue/convertedInvestAmount (which track live margin) — so unlike
// stocks/crypto, (totalFutures - futuresInvested) / futuresInvested would silently
// diverge from what each row displays. Aggregate as a margin-weighted average of each
// row's own (correct) pnlPercent instead, so this always agrees with the table below.
function futuresPnlPercent(futures: FutureInvestment[]): number | null {
  const rows = futures.filter((f) => f.pnlPercent != null && f.convertedInvestAmount > 0);
  const base = sum(rows, (f) => f.convertedInvestAmount);
  if (base <= 0) return null;
  return sum(rows, (f) => (f.pnlPercent ?? 0) * f.convertedInvestAmount) / base;
}

export function computeSummary(
  { deposits, stocks, crypto, futures }: {
    deposits: CashDeposit[];
    stocks: StockInvestment[];
    crypto: CryptoInvestment[];
    futures: FutureInvestment[];
  },
  currency: Currency,
  fxRates: Record<string, number>,
) {
  const totals = {
    deposits: sum(deposits, (d) => d.convertedAmount ?? 0),
    stocks:   sum(stocks, currentOrInvested),
    crypto:   sum(crypto, currentOrInvested),
    futures:  sum(futures, currentOrInvested),
  };
  const invested = {
    stocks:  sum(stocks, (s) => s.convertedInvestAmount),
    crypto:  sum(crypto, (c) => c.convertedInvestAmount),
    futures: sum(futures, (f) => f.convertedInvestAmount),
  };
  const pnl = {
    stocks:  groupPnlPercent(stocks, totals.stocks, invested.stocks),
    crypto:  groupPnlPercent(crypto, totals.crypto, invested.crypto),
    futures: futuresPnlPercent(futures),
  };
  const grandTotal = totals.deposits + totals.stocks + totals.crypto + totals.futures;

  const items: SummaryItem[] = [
    {
      label: "Cash Deposits", value: totals.deposits, pnlPercent: null, pnlAmount: null,
      share: shareOf(totals.deposits, grandTotal), usdValue: null,
    },
    {
      label: "Stock Investments", value: totals.stocks, pnlPercent: pnl.stocks,
      pnlAmount: pnlAmountOf(pnl.stocks, totals.stocks, invested.stocks),
      share: shareOf(totals.stocks, grandTotal), usdValue: usdEquivalent(totals.stocks, currency, fxRates),
    },
    {
      label: "Crypto Investments", value: totals.crypto, pnlPercent: pnl.crypto,
      pnlAmount: pnlAmountOf(pnl.crypto, totals.crypto, invested.crypto),
      share: shareOf(totals.crypto, grandTotal), usdValue: usdEquivalent(totals.crypto, currency, fxRates),
    },
    {
      label: "Futures", value: totals.futures, pnlPercent: pnl.futures,
      pnlAmount: pnlAmountOf(pnl.futures, totals.futures, invested.futures),
      share: shareOf(totals.futures, grandTotal),
      // Unlike the others, always resolves to a value (not null just because the currency is
      // already USD). For Hyperliquid rows, convertedInvestAmount is the fixed entry-time capital
      // (margin - unrealizedPnl, backed out because Hyperliquid's live margin already absorbs PnL)
      // — a genuinely different quantity from the top total (current equity), not a re-conversion.
      usdValue: toUsd(invested.futures, currency, fxRates),
      usdLabel: "Invested",
    },
  ];

  return { totals, grandTotal, items };
}
