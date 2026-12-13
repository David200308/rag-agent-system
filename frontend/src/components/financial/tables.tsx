"use client";

import type { ReactNode } from "react";
import { Bell, Pencil, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import {
  FUTURE_EXCHANGE_KIND_LABELS,
  type Card,
  type CashDeposit,
  type CryptoInvestment,
  type Currency,
  type FutureInvestment,
  type SalaryUsageRecord,
  type StockInvestment,
  formatAmount,
  formatPrice,
} from "@/types/financial";
import {
  type useSort,
  type StockGroup,
  formatPercentOfTotal, NETWORK_COLORS, TYPE_COLORS, EXCHANGE_KIND_COLORS, formatExpiry, toTradingViewSymbol,
} from "./utils";
import { Th, PnlBadge, SymbolIcon } from "./shared-ui";
import { SymbolHoverChart } from "./symbol-hover-chart";
import { StockGroupRows } from "./stock-table";
import { SalaryLineChart } from "./salary-chart";
import { currentOrInvested } from "./summary";

type Sort = ReturnType<typeof useSort>;

const thCls = "border-b border-[--color-border] bg-[--color-surface-raised] text-xs text-[--color-muted]";
const rowCls = "border-b border-[--color-border]/50 hover:bg-[--color-border]/20";
const thPlainCls = "px-4 py-2.5 text-xs font-medium text-[--color-muted]";
const numCls = "px-4 py-3 text-right tabular-nums";

/** Masks a formatted amount when amounts are hidden. */
export const mask = (hide: boolean, formatted: string) => (hide ? "***" : formatted);

// ── Shared building blocks ────────────────────────────────────────────────────

const Dash = () => <span className="text-[--color-muted]">—</span>;

/** A cell that renders `render(value)`, or a dash when the value is missing. */
function OptCell<T>({ value, render, className = numCls }: Readonly<{
  value: T | null | undefined;
  render: (v: T) => ReactNode;
  className?: string;
}>) {
  return <td className={className}>{value == null ? <Dash /> : render(value)}</td>;
}

function RowActions({ onAlert, onEdit, onDelete }: Readonly<{
  onAlert?: () => void;
  onEdit?: () => void;
  onDelete: () => void;
}>) {
  return (
    <td className="px-4 py-3">
      <div className="flex justify-end gap-1">
        {onAlert && (
          <Button size="icon" variant="ghost" className="h-7 w-7" onClick={onAlert}>
            <Bell className="h-3.5 w-3.5 text-[--color-muted]" />
          </Button>
        )}
        {onEdit && (
          <Button size="icon" variant="ghost" className="h-7 w-7" onClick={onEdit}>
            <Pencil className="h-3.5 w-3.5 text-[--color-muted]" />
          </Button>
        )}
        <Button size="icon" variant="ghost" className="h-7 w-7" onClick={onDelete}>
          <Trash2 className="h-3.5 w-3.5 text-red-400" />
        </Button>
      </div>
    </td>
  );
}

function TableShell({ head, children }: Readonly<{ head: ReactNode; children: ReactNode }>) {
  return (
    <div className="overflow-x-auto rounded-xl border border-[--color-border]">
      <table className="w-full text-sm">
        <thead>
          <tr className={thCls}>
            {head}
            <th className="px-4 py-2.5" />
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

const PlainTh = ({ label, right = false }: Readonly<{ label: ReactNode; right?: boolean }>) => (
  <th className={`${thPlainCls} ${right ? "text-right" : "text-left"}`}>{label}</th>
);

interface RowHandlers<T> {
  onEdit: (row: T) => void;
  onDelete: (row: T) => void;
}

// ── Cash deposits ─────────────────────────────────────────────────────────────

const DEPOSIT_TYPE_CLS = {
  fixed: "bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300",
  other: "bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-300",
};

function DepositRow({ d, currency, total, hide, onEdit, onDelete }: Readonly<{
  d: CashDeposit; currency: Currency; total: number; hide: boolean;
} & RowHandlers<CashDeposit>>) {
  const typeCls = d.depositType === "FIXED" ? DEPOSIT_TYPE_CLS.fixed : DEPOSIT_TYPE_CLS.other;
  return (
    <tr className={rowCls}>
      <td className="px-4 py-3 font-medium">{d.platform}</td>
      <td className="px-4 py-3 text-[--color-muted]">{d.platformType}</td>
      <td className="px-4 py-3 text-[--color-muted]">{d.countryRegion || "—"}</td>
      <td className="px-4 py-3">
        <span className={`rounded px-1.5 py-0.5 text-xs font-medium ${typeCls}`}>{d.depositType}</span>
      </td>
      <td className={numCls}>{mask(hide, formatAmount(d.amount, d.currency))}</td>
      <td className={`${numCls} text-[--color-muted]`}>{mask(hide, formatAmount(d.convertedAmount, currency))}</td>
      <td className={`${numCls} text-xs text-[--color-muted]`}>{formatPercentOfTotal(d.convertedAmount ?? 0, total)}</td>
      <RowActions onEdit={() => onEdit(d)} onDelete={() => onDelete(d)} />
    </tr>
  );
}

export function DepositsTable({ rows, sort, currency, total, hide, onEdit, onDelete }: Readonly<{
  rows: CashDeposit[]; sort: Sort; currency: Currency; total: number; hide: boolean;
} & RowHandlers<CashDeposit>>) {
  const th = (label: string, column: string, right = false) => (
    <Th label={label} column={column} sort={sort.sort} onSort={sort.toggle} right={right} />
  );
  return (
    <TableShell head={<>
      {th("Platform", "platform")}
      {th("Type", "platformType")}
      {th("Country", "countryRegion")}
      {th("F/X", "depositType")}
      {th("Amount", "amount", true)}
      {th(`≈ ${currency}`, "convertedAmount", true)}
      <PlainTh label="% of Total" right />
    </>}>
      {rows.map((d) => (
        <DepositRow key={d.id} d={d} currency={currency} total={total} hide={hide} onEdit={onEdit} onDelete={onDelete} />
      ))}
    </TableShell>
  );
}

// ── Stocks ────────────────────────────────────────────────────────────────────

export function StocksTable({ groups, sort, currency, total, hide, expanded, onToggle, onEdit, onDelete, onAlert }: Readonly<{
  groups: StockGroup[]; sort: Sort; currency: Currency; total: number; hide: boolean;
  expanded: Set<string>; onToggle: (symbol: string) => void;
  onEdit: (row: StockInvestment) => void;
  onDelete: (id: string) => void; onAlert: (symbol: string) => void;
}>) {
  const th = (label: string, column: string, right = false) => (
    <Th label={label} column={column} sort={sort.sort} onSort={sort.toggle} right={right} />
  );
  return (
    <TableShell head={<>
      {th("Symbol", "symbol")}
      {th("Name", "name")}
      {th("Type", "stockType")}
      {th("Shares", "stockAmount", true)}
      {th("Invested", "investAmount", true)}
      <PlainTh label="Avg Price" right />
      {th("Price", "currentPrice", true)}
      {th("Value", "currentValue", true)}
      {th(`≈ ${currency}`, "convertedCurrentValue", true)}
      {th("P&L%", "pnlPercent", true)}
      <PlainTh label="% of Total" right />
    </>}>
      {groups.map((group) => (
        <StockGroupRows
          key={group.symbol}
          group={group}
          expanded={expanded.has(group.symbol)}
          onToggle={() => onToggle(group.symbol)}
          defaultCurrency={currency}
          total={total}
          hideAmounts={hide}
          onEdit={onEdit}
          onDelete={onDelete}
          onAlert={onAlert}
        />
      ))}
    </TableShell>
  );
}

// ── Crypto ────────────────────────────────────────────────────────────────────

function CryptoRow({ c, currency, total, hide, onEdit, onDelete, onAlert }: Readonly<{
  c: CryptoInvestment; currency: Currency; total: number; hide: boolean; onAlert: (symbol: string) => void;
} & RowHandlers<CryptoInvestment>>) {
  const avgPrice = c.amount > 0 ? c.investAmount / c.amount : null;
  const converted = currentOrInvested(c);
  return (
    <tr className={rowCls}>
      <td className="px-4 py-3 font-semibold">
        <span className="inline-flex items-center gap-1.5">
          <SymbolIcon logoUrl={c.logoUrl} symbol={c.symbol} />
          <SymbolHoverChart tvSymbol={toTradingViewSymbol(c.symbol, "crypto")}>{c.symbol}</SymbolHoverChart>
        </span>
      </td>
      <td className="px-4 py-3">{c.name}</td>
      <td className={numCls}>{mask(hide, String(c.amount))}</td>
      <td className={numCls}>{mask(hide, formatAmount(c.investAmount, c.currency))}</td>
      <OptCell value={avgPrice} render={(p) => (
        <span>{mask(hide, formatPrice(p))} <span className="text-[10px] text-[--color-muted]">{c.currency}</span></span>
      )} />
      <OptCell value={c.currentPrice} render={(p) => mask(hide, formatAmount(p, "USD"))} />
      <OptCell value={c.currentValue} render={(v) => mask(hide, formatAmount(v, "USD"))} />
      <td className={`${numCls} text-[--color-muted]`}>{mask(hide, formatAmount(converted, currency))}</td>
      <OptCell value={c.pnlPercent} render={(pct) => (
        <PnlBadge percent={pct} amount={converted - c.convertedInvestAmount} currency={currency} hide={hide} />
      )} />
      <td className={`${numCls} text-xs text-[--color-muted]`}>{formatPercentOfTotal(converted, total)}</td>
      <RowActions onAlert={() => onAlert(c.symbol)} onEdit={() => onEdit(c)} onDelete={() => onDelete(c)} />
    </tr>
  );
}

export function CryptoTable({ rows, sort, currency, total, hide, onEdit, onDelete, onAlert }: Readonly<{
  rows: CryptoInvestment[]; sort: Sort; currency: Currency; total: number; hide: boolean;
  onAlert: (symbol: string) => void;
} & RowHandlers<CryptoInvestment>>) {
  const th = (label: string, column: string, right = false) => (
    <Th label={label} column={column} sort={sort.sort} onSort={sort.toggle} right={right} />
  );
  return (
    <TableShell head={<>
      {th("Symbol", "symbol")}
      {th("Name", "name")}
      {th("Amount", "amount", true)}
      {th("Invested", "investAmount", true)}
      <PlainTh label="Avg Price" right />
      {th("Price (USD)", "currentPrice", true)}
      {th("Value (USD)", "currentValue", true)}
      {th(`≈ ${currency}`, "convertedCurrentValue", true)}
      {th("P&L%", "pnlPercent", true)}
      <PlainTh label="% of Total" right />
    </>}>
      {rows.map((c) => (
        <CryptoRow key={c.id} c={c} currency={currency} total={total} hide={hide}
          onEdit={onEdit} onDelete={onDelete} onAlert={onAlert} />
      ))}
    </TableShell>
  );
}

// ── Futures ───────────────────────────────────────────────────────────────────

const SIDE_CLS = {
  LONG:  "bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-300",
  SHORT: "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300",
};

function fundingCls(funding: number | null | undefined): string {
  if (funding == null || funding === 0) return "";
  if (funding < 0) return "text-red-500";
  return "text-green-600";
}

function shortAddress(address: string | null | undefined): string {
  if (!address) return "—";
  return `${address.slice(0, 6)}…${address.slice(-4)} (no open positions)`;
}

function FutureExchangeCell({ f }: Readonly<{ f: FutureInvestment }>) {
  return (
    <td className="px-4 py-3">
      <div className="flex items-center gap-1.5">
        <span className={`rounded px-1.5 py-0.5 text-xs font-medium ${EXCHANGE_KIND_COLORS[f.exchangeKind]}`}>
          {FUTURE_EXCHANGE_KIND_LABELS[f.exchangeKind]}
        </span>
        <span className="text-xs text-[--color-muted]">{f.exchange}</span>
        {f.source !== "MANUAL" && (
          <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300">Auto</span>
        )}
      </div>
    </td>
  );
}

function FutureSymbolCell({ f }: Readonly<{ f: FutureInvestment }>) {
  if (!f.symbol) {
    return (
      <td className="px-4 py-3 font-medium">
        <span className="text-xs text-[--color-muted]" title={f.connectionAddress ?? undefined}>
          {shortAddress(f.connectionAddress)}
        </span>
      </td>
    );
  }
  // Hover chart only for DEX rows — Hyperliquid's bare base-symbol convention (BTC, ETH)
  // matches toTradingViewSymbol's mapping. CEX rows use each exchange's own native
  // instrument id (e.g. "BTC-USDT-SWAP"), which that mapping wasn't built for.
  const isDex = f.exchangeKind === "CRYPTO_DEX";
  return (
    <td className="px-4 py-3 font-medium">
      <span className="inline-flex items-center gap-1.5">
        <SymbolIcon logoUrl={null} symbol={f.symbol} />
        {isDex && (
          <SymbolHoverChart tvSymbol={toTradingViewSymbol(f.symbol, "crypto", undefined, f.hyperliquidDex, f.exchange)}>
            {f.symbol}
          </SymbolHoverChart>
        )}
        {!isDex && f.symbol}
      </span>
    </td>
  );
}

function FutureRow({ f, currency, total, hide, onEdit, onDelete }: Readonly<{
  f: FutureInvestment; currency: Currency; total: number; hide: boolean;
} & RowHandlers<FutureInvestment>>) {
  const converted = currentOrInvested(f);
  const money = (v: number) => mask(hide, formatAmount(v, f.currency));
  const price = (v: number) => mask(hide, formatPrice(v));
  return (
    <tr className={rowCls}>
      <FutureExchangeCell f={f} />
      <FutureSymbolCell f={f} />
      <OptCell className="px-4 py-3" value={f.side} render={(side) => (
        <span className={`rounded px-1.5 py-0.5 text-xs font-medium ${SIDE_CLS[side]}`}>{side}</span>
      )} />
      <OptCell value={f.quantity} render={(q) => mask(hide, String(q))} />
      <OptCell value={f.entryPrice} render={price} />
      <OptCell value={f.currentPrice} render={price} />
      <OptCell value={f.currentValue} render={money} />
      <OptCell value={f.leverage} render={(l) => `${l}x`} />
      <OptCell value={f.margin} render={money} />
      <OptCell value={f.liquidationPrice} render={price} />
      <OptCell className={`${numCls} ${fundingCls(f.fundingSinceOpen)}`} value={f.fundingSinceOpen} render={money} />
      <OptCell value={f.pnlPercent} render={(pct) => (
        <PnlBadge percent={pct} amount={converted - f.convertedInvestAmount} currency={currency} hide={hide} />
      )} />
      <td className={`${numCls} text-xs text-[--color-muted]`}>{formatPercentOfTotal(converted, total)}</td>
      <RowActions
        onEdit={f.source === "MANUAL" ? () => onEdit(f) : undefined}
        onDelete={() => onDelete(f)}
      />
    </tr>
  );
}

const FUTURE_COLUMNS: [string, boolean][] = [
  ["Exchange", false], ["Symbol", false], ["Side", false], ["Qty", true], ["Entry Price", true],
  ["Price", true], ["Value", true], ["Leverage", true], ["Margin", true], ["Liq. Price", true],
  ["Funding", true], ["P&L%", true], ["% of Total", true],
];

export function FuturesTable({ rows, currency, total, hide, onEdit, onDelete }: Readonly<{
  rows: FutureInvestment[]; currency: Currency; total: number; hide: boolean;
} & RowHandlers<FutureInvestment>>) {
  return (
    <TableShell head={FUTURE_COLUMNS.map(([label, right]) => <PlainTh key={label} label={label} right={right} />)}>
      {rows.map((f) => (
        <FutureRow key={f.id} f={f} currency={currency} total={total} hide={hide} onEdit={onEdit} onDelete={onDelete} />
      ))}
    </TableShell>
  );
}

// ── Cards ─────────────────────────────────────────────────────────────────────

function SharedCreditBadge({ card }: Readonly<{ card: Card }>) {
  if (!card.types.includes("Credit") || card.sharedCredit == null) return <Dash />;
  if (card.sharedCredit) {
    return <span className="rounded bg-amber-100 px-1.5 py-0.5 text-xs font-medium text-amber-700 dark:bg-amber-900/30 dark:text-amber-300">Shared</span>;
  }
  return <span className="rounded bg-slate-100 px-1.5 py-0.5 text-xs font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">Dedicated</span>;
}

function CardRow({ c, hide, onEdit, onDelete }: Readonly<{ c: Card; hide: boolean } & RowHandlers<Card>>) {
  return (
    <tr className={rowCls}>
      <td className="px-4 py-3 font-medium">{c.bank}</td>
      <td className="px-4 py-3 text-[--color-muted]">{c.countryRegion || "—"}</td>
      <td className="px-4 py-3">{c.cardName}</td>
      <td className="px-4 py-3">
        <div className="flex flex-wrap gap-1">
          {c.types.map((t) => (
            <span key={t} className={`rounded px-1.5 py-0.5 text-xs font-medium ${TYPE_COLORS[t]}`}>{t}</span>
          ))}
        </div>
      </td>
      <td className="px-4 py-3">
        <span className={`rounded px-1.5 py-0.5 text-xs font-medium ${NETWORK_COLORS[c.network]}`}>{c.network}</span>
      </td>
      <td className="px-4 py-3 tabular-nums">{formatExpiry(c.expireDate)}</td>
      <OptCell value={c.creditLimit} render={(limit) => (
        <span>
          {c.creditLimitCurrency && <span className="mr-1 text-xs text-[--color-muted]">{c.creditLimitCurrency}</span>}
          {mask(hide, limit.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 0 }))}
        </span>
      )} />
      <td className="px-4 py-3"><SharedCreditBadge card={c} /></td>
      <RowActions onEdit={() => onEdit(c)} onDelete={() => onDelete(c)} />
    </tr>
  );
}

export function CardsTable({ rows, sort, hide, onEdit, onDelete }: Readonly<{
  rows: Card[]; sort: Sort; hide: boolean;
} & RowHandlers<Card>>) {
  const th = (label: string, column: string, right = false) => (
    <Th label={label} column={column} sort={sort.sort} onSort={sort.toggle} right={right} />
  );
  return (
    <TableShell head={<>
      {th("Bank", "bank")}
      {th("Country", "countryRegion")}
      {th("Card Name", "cardName")}
      <PlainTh label="Types" />
      {th("Network", "network")}
      {th("Expiry", "expireDate")}
      {th("Credit Limit", "creditLimit", true)}
      <PlainTh label="Shared Credit" />
    </>}>
      {rows.map((c) => (
        <CardRow key={c.id} c={c} hide={hide} onEdit={onEdit} onDelete={onDelete} />
      ))}
    </TableShell>
  );
}

// ── Salary & expense ──────────────────────────────────────────────────────────

function formatSalaryAmount(v: number, currency: string): string {
  if (v === 0) return "—";
  return new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 2 }).format(v);
}

const SALARY_AMOUNT_FIELDS = [
  "salary", "bonus", "retirementSavingEmployee", "retirementSavingEmployer",
  "tax", "houseRent", "livingExpense", "otherExpense",
] as const;

function SalaryRow({ r, hide, onEdit, onDelete }: Readonly<{ r: SalaryUsageRecord; hide: boolean } & RowHandlers<SalaryUsageRecord>>) {
  const fmt = (v: number) => mask(hide, formatSalaryAmount(v, r.currency));
  return (
    <tr className={rowCls}>
      <td className="px-4 py-3 font-medium tabular-nums">{r.year}/{String(r.month).padStart(2, "0")}</td>
      <td className="px-4 py-3 text-[--color-muted]">{r.region} / {r.currency}</td>
      {SALARY_AMOUNT_FIELDS.map((field) => <td key={field} className={numCls}>{fmt(r[field])}</td>)}
      <td className={`${numCls} font-semibold`}>{fmt(r.totalExpense)}</td>
      <RowActions onEdit={() => onEdit(r)} onDelete={() => onDelete(r)} />
    </tr>
  );
}

export function SalaryTable({ rows, sort, hide, onEdit, onDelete }: Readonly<{
  rows: SalaryUsageRecord[]; sort: Sort; hide: boolean;
} & RowHandlers<SalaryUsageRecord>>) {
  const th = (label: string, column: string, right = false) => (
    <Th label={label} column={column} sort={sort.sort} onSort={sort.toggle} right={right} />
  );
  return (
    <>
      <SalaryLineChart records={rows} hide={hide} />
      <TableShell head={<>
        {th("Year / Month", "year")}
        {th("Region / Currency", "region")}
        {th("Salary (Excl. Retirement)", "salary", true)}
        {th("Bonus", "bonus", true)}
        {th("Retirement (Emp.)", "retirementSavingEmployee", true)}
        {th("Retirement (Emplr.)", "retirementSavingEmployer", true)}
        {th("Tax", "tax", true)}
        <PlainTh right label={<>House Rent <span className="opacity-60">*</span></>} />
        {th("Living Expense", "livingExpense", true)}
        {th("Other Expense", "otherExpense", true)}
        {th("Total Expense", "totalExpense", true)}
      </>}>
        {rows.map((r) => (
          <SalaryRow key={r.id} r={r} hide={hide} onEdit={onEdit} onDelete={onDelete} />
        ))}
      </TableShell>
      <p className="text-[11px] text-[--color-muted]">
        * House Rent: some months are paid in the following month.
      </p>
    </>
  );
}

const monthInputCls = "rounded-md border border-[--color-border] bg-[--color-surface] px-2.5 py-1.5 text-xs outline-none focus:border-[--color-primary] focus:ring-1 focus:ring-[--color-primary]/30";

export function SalaryRangeFilter({ from, to, onFrom, onTo }: Readonly<{
  from: string; to: string; onFrom: (v: string) => void; onTo: (v: string) => void;
}>) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-xs text-[--color-muted]">From</span>
      <input type="month" value={from} onChange={(e) => onFrom(e.target.value)} className={monthInputCls} />
      <span className="text-xs text-[--color-muted]">To</span>
      <input type="month" value={to} onChange={(e) => onTo(e.target.value)} className={monthInputCls} />
      {(from || to) && (
        <button onClick={() => { onFrom(""); onTo(""); }} className="text-xs text-[--color-muted] hover:text-red-500">
          Clear
        </button>
      )}
    </div>
  );
}
