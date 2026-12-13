"use client";

import type {
  Card,
  CashDeposit,
  CryptoInvestment,
  Currency,
  FutureInvestment,
  SalaryUsageRecord,
  StockInvestment,
} from "@/types/financial";
import type { Tab } from "./utils";
import { Modal } from "./shared-ui";
import {
  type DepositFields, type StockFields, type CryptoFields, type CardFields, type FutureFields, type SalaryFields,
  emptyDeposit, emptyStock, emptyCrypto, emptyCard, emptyFuture, emptySalary,
  DepositForm, StockForm, CryptoForm, CardForm, FutureForm, SalaryForm,
} from "./forms";
import { AlertModal } from "./AlertModal";

/** An add modal has no item; an edit modal carries the row being edited. */
export type ModalState =
  | { kind: "deposits"; item?: CashDeposit }
  | { kind: "stocks";   item?: StockInvestment }
  | { kind: "crypto";   item?: CryptoInvestment }
  | { kind: "futures";  item?: FutureInvestment }
  | { kind: "cards";    item?: Card }
  | { kind: "salary";   item?: SalaryUsageRecord }
  | { kind: "alert"; symbol: string; assetType: "CRYPTO" | "STOCK" };

const titleFor = (noun: string, item: unknown) => `${item ? "Edit" : "Add"} ${noun}`;

// ── Row → form fields (or empty fields for a new row) ─────────────────────────

function depositFields(d?: CashDeposit): DepositFields {
  if (!d) return emptyDeposit();
  return {
    platform: d.platform, platformType: d.platformType, countryRegion: d.countryRegion,
    depositType: d.depositType, currency: d.currency as Currency, amount: d.amount,
  };
}

function stockFields(s?: StockInvestment): StockFields {
  if (!s) return emptyStock();
  return {
    broker: s.broker, stockType: s.stockType, symbol: s.symbol, name: s.name,
    stockAmount: s.stockAmount, investAmount: s.investAmount, currency: s.currency as Currency, fee: s.fee,
  };
}

function cryptoFields(c?: CryptoInvestment): CryptoFields {
  if (!c) return emptyCrypto();
  return {
    name: c.name, symbol: c.symbol, amount: c.amount, investAmount: c.investAmount,
    currency: c.currency as Currency,
  };
}

function futureFields(f?: FutureInvestment): FutureFields {
  if (!f) return emptyFuture();
  return {
    exchangeKind: f.exchangeKind, exchange: f.exchange, symbol: f.symbol, side: f.side,
    quantity: f.quantity, entryPrice: f.entryPrice, leverage: f.leverage,
    currency: f.currency as Currency, connectionAddress: f.connectionAddress,
  };
}

function cardFields(c?: Card): CardFields {
  if (!c) return emptyCard();
  return {
    bank: c.bank, countryRegion: c.countryRegion, types: c.types, cardName: c.cardName,
    network: c.network, expireDate: c.expireDate, creditLimit: c.creditLimit,
    creditLimitCurrency: c.creditLimitCurrency ?? "HKD", sharedCredit: c.sharedCredit,
  };
}

function salaryFields(r?: SalaryUsageRecord): SalaryFields {
  if (!r) return emptySalary();
  return {
    year: r.year, month: r.month, region: r.region, currency: r.currency, salary: r.salary, bonus: r.bonus,
    retirementSavingEmployee: r.retirementSavingEmployee, retirementSavingEmployer: r.retirementSavingEmployer,
    tax: r.tax, houseRent: r.houseRent, livingExpense: r.livingExpense, otherExpense: r.otherExpense,
  };
}

const withTotalExpense = (d: SalaryFields) => ({
  ...d,
  totalExpense: d.tax + d.livingExpense + d.houseRent + d.otherExpense,
});

export interface ModalSuggestions {
  deposit: { platforms: string[]; platformTypes: string[]; countries: string[] };
  brokers: string[];
  banks: string[];
  regions: string[];
}

export function FinancialModals({ modal, saving, suggestions, onSave, onClose }: Readonly<{
  modal: ModalState | null;
  saving: boolean;
  suggestions: ModalSuggestions;
  /** Creates (no id) or updates the row, then closes the modal and reloads that list. */
  onSave: (kind: Tab, id: string | undefined, body: object) => Promise<void>;
  onClose: () => void;
}>) {
  if (!modal) return null;
  const form = { onCancel: onClose, saving };

  switch (modal.kind) {
    case "deposits":
      return (
        <Modal title={titleFor("Cash Deposit", modal.item)} onClose={onClose}>
          <DepositForm initial={depositFields(modal.item)} suggestions={suggestions.deposit}
            onSave={(d) => onSave("deposits", modal.item?.id, d)} {...form} />
        </Modal>
      );
    case "stocks":
      return (
        <Modal title={titleFor("Stock", modal.item)} onClose={onClose}>
          <StockForm initial={stockFields(modal.item)} brokers={suggestions.brokers}
            onSave={(d) => onSave("stocks", modal.item?.id, d)} {...form} />
        </Modal>
      );
    case "crypto":
      return (
        <Modal title={titleFor("Crypto", modal.item)} onClose={onClose}>
          <CryptoForm initial={cryptoFields(modal.item)}
            onSave={(d) => onSave("crypto", modal.item?.id, d)} {...form} />
        </Modal>
      );
    case "futures":
      return (
        <Modal title={titleFor("Future", modal.item)} onClose={onClose}>
          <FutureForm initial={futureFields(modal.item)}
            onSave={(d) => onSave("futures", modal.item?.id, d)} {...form} />
        </Modal>
      );
    case "cards":
      return (
        <Modal title={titleFor("Card", modal.item)} onClose={onClose}>
          <CardForm initial={cardFields(modal.item)} banks={suggestions.banks}
            onSave={(d) => onSave("cards", modal.item?.id, d)} {...form} />
        </Modal>
      );
    case "salary":
      return (
        <Modal title={titleFor("Salary Record", modal.item)} onClose={onClose}>
          <SalaryForm initial={salaryFields(modal.item)} regions={suggestions.regions}
            onSave={(d) => onSave("salary", modal.item?.id, withTotalExpense(d))} {...form} />
        </Modal>
      );
    case "alert":
      return <AlertModal symbol={modal.symbol} assetType={modal.assetType} onClose={onClose} />;
  }
}
