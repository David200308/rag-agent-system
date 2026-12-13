"use client";

import { Fragment, useCallback, useEffect, useState, type ReactNode } from "react";
import { Plus, RefreshCw, ChevronDown, Eye, EyeOff, Search } from "lucide-react";
import { Button } from "@/components/ui/Button";
import {
  CURRENCIES,
  type Card,
  type CashDeposit,
  type CryptoInvestment,
  type Currency,
  type FutureInvestment,
  type SalaryUsageRecord,
  type StockInvestment,
  formatAmount,
} from "@/types/financial";
import { type Tab, sortData, groupStocksBySymbol, useSort, unique } from "./utils";
import { SummaryCard, ListState } from "./shared-ui";
import { DownloadModal } from "./download-modal";
import { computeSummary, type SummaryItem } from "./summary";
import { upsert, useFinancialData } from "./use-financial-data";
import { FinancialModals, type ModalState } from "./financial-modals";
import {
  mask,
  DepositsTable, StocksTable, CryptoTable, FuturesTable, CardsTable, SalaryTable, SalaryRangeFilter,
} from "./tables";

/** Per-tab tab-bar label, "Add …" button label, search placeholder noun and empty-state text. */
const TAB_CONFIG: Record<Tab, { label: string; addLabel: string; searchNoun: string; matchNoun: string; noneText: string }> = {
  deposits: { label: "Cash Deposits",      addLabel: "Deposit", searchNoun: "deposits",       matchNoun: "deposits", noneText: "No cash deposits yet." },
  stocks:   { label: "Stocks",             addLabel: "Stock",   searchNoun: "stocks",         matchNoun: "stocks",   noneText: "No stock investments yet." },
  crypto:   { label: "Crypto",             addLabel: "Crypto",  searchNoun: "crypto",         matchNoun: "crypto",   noneText: "No crypto investments yet." },
  futures:  { label: "Futures",            addLabel: "Future",  searchNoun: "futures",        matchNoun: "futures",  noneText: "No futures positions yet." },
  cards:    { label: "Cards",              addLabel: "Card",    searchNoun: "cards",          matchNoun: "cards",    noneText: "No cards yet." },
  salary:   { label: "Salary & Expense",   addLabel: "Record",  searchNoun: "salary records", matchNoun: "records",  noneText: "No salary records yet." },
};
const TABS = Object.keys(TAB_CONFIG) as Tab[];

// ── Pure helpers ──────────────────────────────────────────────────────────────

/** Rows whose fields contain the (lower-cased) query; all rows when the query is empty. */
function filterRows<T>(rows: T[], q: string, fields: (row: T) => (string | null | undefined)[]): T[] {
  if (!q) return rows;
  return rows.filter((row) => fields(row).some((v) => v?.toLowerCase().includes(q)));
}

const yearMonth = (r: SalaryUsageRecord) => `${r.year}-${String(r.month).padStart(2, "0")}`;

function inMonthRange(r: SalaryUsageRecord, from: string, to: string): boolean {
  const ym = yearMonth(r);
  if (from && ym < from) return false;
  if (to && ym > to) return false;
  return true;
}

function emptyText(tab: Tab, searchTerm: string): string {
  const cfg = TAB_CONFIG[tab];
  if (!searchTerm) return cfg.noneText;
  return `No ${cfg.matchNoun} matching "${searchTerm}".`;
}

function tabCls(active: boolean): string {
  const state = active
    ? "bg-black text-white dark:bg-white dark:text-black"
    : "text-[--color-muted] hover:bg-[--color-border]/50";
  return `px-4 py-2 text-xs font-medium rounded-md transition-colors ${state}`;
}

/** A Set of strings with an add/remove toggle. */
function useToggleSet() {
  const [set, setSet] = useState<Set<string>>(new Set());
  const toggle = useCallback((key: string) => {
    setSet((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);
  return [set, toggle] as const;
}

// ── Header pieces ─────────────────────────────────────────────────────────────

const iconBtnCls = "rounded-md p-1.5 text-[--color-muted] hover:bg-[--color-border]/50 disabled:opacity-50";

function HeaderToolbar({ hide, onToggleHide, refreshing, onRefresh, onDownload, currency, onCurrency }: Readonly<{
  hide: boolean; onToggleHide: () => void;
  refreshing: boolean; onRefresh: () => void;
  onDownload: () => void;
  currency: Currency; onCurrency: (c: Currency) => void;
}>) {
  const EyeIcon = hide ? EyeOff : Eye;
  return (
    <div className="flex items-center gap-2">
      <button onClick={onToggleHide} title={hide ? "Show amounts" : "Hide amounts"} className={iconBtnCls}>
        <EyeIcon className="h-3.5 w-3.5" />
      </button>
      <button onClick={onRefresh} disabled={refreshing} title="Refresh prices & rates" className={iconBtnCls}>
        <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
      </button>
      <button
        onClick={onDownload}
        title="Download report"
        className="flex items-center gap-1.5 rounded-md border border-[--color-border] bg-[--color-surface] px-2.5 py-1.5 text-xs text-[--color-muted] hover:text-inherit"
      >
        Download
      </button>
      <div className="relative flex items-center gap-1.5 rounded-md border border-[--color-border] bg-[--color-surface] px-2.5 py-1.5">
        <span className="text-xs text-[--color-muted]">Default:</span>
        <select
          value={currency}
          onChange={(e) => onCurrency(e.target.value as Currency)}
          className="appearance-none bg-transparent pr-4 text-xs font-medium outline-none cursor-pointer"
        >
          {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <ChevronDown className="pointer-events-none absolute right-1.5 h-3 w-3 text-[--color-muted]" />
      </div>
    </div>
  );
}

function SummaryCards({ items, currency, hide }: Readonly<{ items: SummaryItem[]; currency: Currency; hide: boolean }>) {
  const card = (item: SummaryItem) => (
    <SummaryCard label={item.label} value={item.value} currency={currency}
      pnlPercent={item.pnlPercent} pnlAmount={item.pnlAmount} share={item.share}
      usdValue={item.usdValue} usdLabel={item.usdLabel} hide={hide} />
  );
  const lastIndex = items.length - 1;
  return (
    <>
      {/* Desktop: 4-column grid */}
      <div className="mt-4 hidden sm:grid sm:grid-cols-4 sm:gap-3">
        {items.map((item) => <Fragment key={item.label}>{card(item)}</Fragment>)}
      </div>
      {/* Mobile: swipeable snap carousel */}
      <div className="mt-4 flex gap-3 overflow-x-auto sm:hidden"
        style={{ scrollSnapType: "x mandatory", WebkitOverflowScrolling: "touch" }}>
        {items.map((item, i) => (
          <div key={item.label} className="shrink-0"
            style={{ scrollSnapAlign: "start", width: "78vw", marginRight: i === lastIndex ? "8vw" : undefined }}>
            {card(item)}
          </div>
        ))}
      </div>
    </>
  );
}

function SearchBar({ tab, value, onChange, onAdd }: Readonly<{
  tab: Tab; value: string; onChange: (v: string) => void; onAdd: () => void;
}>) {
  return (
    <div className="mb-4 flex items-center gap-2">
      <div className="relative flex-1">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[--color-muted]" />
        <input
          className="w-full rounded-md border border-[--color-border] bg-[--color-surface] py-1.5 pl-8 pr-3 text-sm outline-none focus:border-[--color-primary] focus:ring-1 focus:ring-[--color-primary]/30"
          placeholder={`Search ${TAB_CONFIG[tab].searchNoun}…`}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      </div>
      <Button size="sm" onClick={onAdd}>
        <Plus className="mr-1.5 h-3.5 w-3.5" />
        Add {TAB_CONFIG[tab].addLabel}
      </Button>
    </div>
  );
}

// ── Main component ────────────────────────────────────────────────────────────

export function FinancialManager() {
  const data = useFinancialData();
  const { defaultCurrency: currency, deposits, stocks, crypto, futures, cards, salary } = data;

  const [tab, setTab] = useState<Tab>("deposits");
  const [hideAmounts, setHideAmounts] = useState(false);
  const [saving, setSaving] = useState(false);
  const [modal, setModal] = useState<ModalState | null>(null);
  const [showDownload, setShowDownload] = useState(false);
  const [expandedStocks, toggleStockGroup] = useToggleSet();

  const depositSort = useSort({ column: "platform", dir: "asc" });
  const stockSort   = useSort({ column: "symbol",   dir: "asc" });
  const cryptoSort  = useSort({ column: "symbol",   dir: "asc" });
  const futureSort  = useSort({ column: "symbol",   dir: "asc" });
  const cardSort    = useSort({ column: "bank",     dir: "asc" });
  const salarySort  = useSort({ column: "year",     dir: "desc" });
  const [salaryFrom, setSalaryFrom] = useState("");
  const [salaryTo,   setSalaryTo]   = useState("");

  const [searchTerm, setSearchTerm] = useState("");
  useEffect(() => { setSearchTerm(""); }, [tab]);
  const q = searchTerm.toLowerCase();

  const { totals, grandTotal, items: summaryItems } = computeSummary(
    { deposits: deposits.items, stocks: stocks.items, crypto: crypto.items, futures: futures.items },
    currency, data.fxRates,
  );

  // Lists that load lazily on first visit to their tab.
  const lazyLoaders: Partial<Record<Tab, () => Promise<void>>> = { cards: cards.ensure, salary: salary.ensure };
  const selectTab = (t: Tab) => { setTab(t); void lazyLoaders[t]?.(); };

  const reloaders: Record<Tab, () => Promise<void>> = {
    deposits: deposits.reload, stocks: stocks.reload, crypto: crypto.reload,
    futures: futures.reload, cards: cards.reload, salary: salary.reload,
  };
  const save = async (kind: Tab, id: string | undefined, body: object) => {
    setSaving(true);
    try {
      await upsert(kind, id, body);
      setModal(null);
      await reloaders[kind]();
    } finally {
      setSaving(false);
    }
  };

  const openDownload = async () => {
    await Promise.all([cards.ensure(), salary.ensure()]);
    setShowDownload(true);
  };

  const filteredDeposits = filterRows(sortData(deposits.items, depositSort.sort), q,
    (d) => [d.platform, d.platformType, d.countryRegion, d.depositType, d.currency]);
  const filteredStocks = filterRows(sortData(stocks.items, stockSort.sort), q,
    (s) => [s.symbol, s.name, s.broker, s.stockType]);
  const stockGroups = sortData(groupStocksBySymbol(filteredStocks), stockSort.sort);
  const filteredCrypto = filterRows(sortData(crypto.items, cryptoSort.sort), q, (c) => [c.symbol, c.name]);
  const filteredFutures = filterRows(sortData(futures.items, futureSort.sort), q,
    (f) => [f.symbol, f.exchange, f.exchangeKind, f.connectionAddress]);
  const filteredCards = filterRows(sortData(cards.items, cardSort.sort), q,
    (c) => [c.bank, c.countryRegion, c.cardName, c.network, c.types.join(" ")]);
  const salaryInRange = sortData(salary.items, salarySort.sort).filter((r) => inMonthRange(r, salaryFrom, salaryTo));
  const filteredSalary = filterRows(salaryInRange, q,
    (r) => [r.region, r.currency, String(r.year), String(r.month).padStart(2, "0")]);

  const tableProps = { currency, hide: hideAmounts };
  const empty = emptyText(tab, searchTerm);

  // Only the active tab's panel is rendered.
  const panels: Record<Tab, ReactNode> = {
    deposits: (
      <ListState empty={filteredDeposits.length === 0} emptyText={empty}>
        <DepositsTable rows={filteredDeposits} sort={depositSort} total={totals.deposits} {...tableProps}
          onEdit={(item: CashDeposit) => setModal({ kind: "deposits", item })}
          onDelete={(d) => void deposits.remove(d.id)} />
      </ListState>
    ),
    stocks: (
      <ListState empty={filteredStocks.length === 0} emptyText={empty}>
        <StocksTable groups={stockGroups} sort={stockSort} total={totals.stocks} {...tableProps}
          expanded={expandedStocks} onToggle={toggleStockGroup}
          onEdit={(item: StockInvestment) => setModal({ kind: "stocks", item })}
          onDelete={(id) => void stocks.remove(id)}
          onAlert={(symbol) => setModal({ kind: "alert", symbol, assetType: "STOCK" })} />
      </ListState>
    ),
    crypto: (
      <ListState empty={filteredCrypto.length === 0} emptyText={empty}>
        <CryptoTable rows={filteredCrypto} sort={cryptoSort} total={totals.crypto} {...tableProps}
          onEdit={(item: CryptoInvestment) => setModal({ kind: "crypto", item })}
          onDelete={(c) => void crypto.remove(c.id)}
          onAlert={(symbol) => setModal({ kind: "alert", symbol, assetType: "CRYPTO" })} />
      </ListState>
    ),
    futures: (
      <ListState empty={filteredFutures.length === 0} emptyText={empty}>
        <FuturesTable rows={filteredFutures} total={totals.futures} {...tableProps}
          onEdit={(item: FutureInvestment) => setModal({ kind: "futures", item })}
          onDelete={(f) => void data.removeFuture(f)} />
      </ListState>
    ),
    cards: (
      <ListState loading={cards.loading} empty={filteredCards.length === 0} emptyText={empty}>
        <CardsTable rows={filteredCards} sort={cardSort} hide={hideAmounts}
          onEdit={(item: Card) => setModal({ kind: "cards", item })}
          onDelete={(c) => void cards.remove(c.id)} />
      </ListState>
    ),
    salary: (
      <div className="flex flex-col gap-4">
        <SalaryRangeFilter from={salaryFrom} to={salaryTo} onFrom={setSalaryFrom} onTo={setSalaryTo} />
        <ListState loading={salary.loading} empty={filteredSalary.length === 0} emptyText={empty}>
          <SalaryTable rows={filteredSalary} sort={salarySort} hide={hideAmounts}
            onEdit={(item: SalaryUsageRecord) => setModal({ kind: "salary", item })}
            onDelete={(r) => void salary.remove(r.id)} />
        </ListState>
      </div>
    ),
  };

  return (
    <div className="flex h-full flex-col">
      {/* Header */}
      <div className="border-b border-[--color-border] px-6 py-4">
        <div className="flex items-center justify-between">
          <h1 className="text-base font-semibold">
            <span>Financial</span>
            <span className="ml-2 text-sm font-normal text-[--color-muted]">
              (Total: {mask(hideAmounts, formatAmount(grandTotal, currency))})
            </span>
          </h1>
          <HeaderToolbar
            hide={hideAmounts} onToggleHide={() => setHideAmounts((v) => !v)}
            refreshing={data.refreshing} onRefresh={() => void data.refresh()}
            onDownload={() => void openDownload()}
            currency={currency} onCurrency={(c) => void data.changeCurrency(c)}
          />
        </div>

        <SummaryCards items={summaryItems} currency={currency} hide={hideAmounts} />

        <div className="mt-4 flex items-center gap-1">
          {TABS.map((t) => (
            <button key={t} className={tabCls(tab === t)} onClick={() => selectTab(t)}>{TAB_CONFIG[t].label}</button>
          ))}
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto px-6 py-4">
        <ListState loading={data.loading} empty={false} emptyText="">
          <SearchBar tab={tab} value={searchTerm} onChange={setSearchTerm} onAdd={() => setModal({ kind: tab })} />
          {panels[tab]}
        </ListState>
      </div>

      <FinancialModals
        modal={modal}
        saving={saving}
        suggestions={{
          deposit: {
            platforms:     unique(deposits.items.map((d) => d.platform)),
            platformTypes: unique(deposits.items.map((d) => d.platformType)),
            countries:     unique(deposits.items.map((d) => d.countryRegion)),
          },
          brokers: unique(stocks.items.map((s) => s.broker)),
          banks:   unique(cards.items.map((c) => c.bank)),
          regions: unique(salary.items.map((r) => r.region)),
        }}
        onSave={save}
        onClose={() => setModal(null)}
      />

      {showDownload && (
        <DownloadModal
          deposits={deposits.items}
          stocks={stocks.items}
          crypto={crypto.items}
          futures={futures.items}
          cards={cards.items}
          salary={salary.items}
          currency={currency}
          grandTotal={grandTotal}
          onClose={() => setShowDownload(false)}
        />
      )}
    </div>
  );
}
