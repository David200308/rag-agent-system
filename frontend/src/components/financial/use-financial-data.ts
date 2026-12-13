"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type {
  Card,
  CashDeposit,
  CryptoInvestment,
  Currency,
  FutureInvestment,
  SalaryUsageRecord,
  StockInvestment,
} from "@/types/financial";
import {
  type Tab,
  apiFetch, apiCreate, apiUpdate, apiDelete, apiRefreshPrices,
  fetchExchangeRates, fetchUserCurrency, saveUserCurrency,
} from "./utils";

/** Creates when there is no id, updates otherwise. */
export async function upsert(kind: Tab, id: string | undefined, body: object): Promise<void> {
  if (id) await apiUpdate(kind, id, body);
  else await apiCreate(kind, body);
}

/** One list of rows from the API, with reload and local remove. */
function useList<T extends { id: string }>(kind: Tab) {
  const [items, setItems] = useState<T[]>([]);
  const reload = useCallback(async () => { setItems(await apiFetch<T>(kind)); }, [kind]);
  const remove = useCallback(async (id: string) => {
    await apiDelete(kind, id);
    setItems((prev) => prev.filter((x) => x.id !== id));
  }, [kind]);
  return { items, setItems, reload, remove };
}

/**
 * A list fetched only the first time it's needed (first tab visit, or before the
 * download modal opens) instead of on mount: cards/salary aren't in the summary cards.
 */
function useLazyList<T extends { id: string }>(kind: Tab) {
  const list = useList<T>(kind);
  const { reload } = list;
  const [loading, setLoading] = useState(false);
  const loadedRef = useRef(false);
  const ensure = useCallback(async () => {
    if (loadedRef.current) return;
    loadedRef.current = true;
    setLoading(true);
    try {
      await reload();
    } catch (e) {
      loadedRef.current = false;
      throw e;
    } finally {
      setLoading(false);
    }
  }, [reload]);
  return { ...list, loading, ensure };
}

export function useFinancialData() {
  const [defaultCurrency, setDefaultCurrency] = useState<Currency>("USD");
  const [fxRates, setFxRates] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const deposits = useList<CashDeposit>("deposits");
  const stocks   = useList<StockInvestment>("stocks");
  const crypto   = useList<CryptoInvestment>("crypto");
  const futures  = useList<FutureInvestment>("futures");
  const cards    = useLazyList<Card>("cards");
  const salary   = useLazyList<SalaryUsageRecord>("salary");

  const setDeposits = deposits.setItems;
  const setStocks   = stocks.setItems;
  const setCrypto   = crypto.setItems;
  const setFutures  = futures.setItems;

  const loadAll = useCallback(async () => {
    const [deps, stks, cry, fut, cur, rates] = await Promise.all([
      apiFetch<CashDeposit>("deposits"),
      apiFetch<StockInvestment>("stocks"),
      apiFetch<CryptoInvestment>("crypto"),
      apiFetch<FutureInvestment>("futures"),
      fetchUserCurrency(),
      fetchExchangeRates(),
    ]);
    setDeposits(deps);
    setStocks(stks);
    setCrypto(cry);
    setFutures(fut);
    setDefaultCurrency(cur as Currency);
    setFxRates(rates);
  }, [setDeposits, setStocks, setCrypto, setFutures]);

  useEffect(() => {
    setLoading(true);
    loadAll().finally(() => setLoading(false));
  }, [loadAll]);

  const changeCurrency = useCallback(async (c: Currency) => {
    setDefaultCurrency(c);
    await saveUserCurrency(c);
    const [deps, stks, cry, fut] = await Promise.all([
      apiFetch<CashDeposit>("deposits"),
      apiFetch<StockInvestment>("stocks"),
      apiFetch<CryptoInvestment>("crypto"),
      apiFetch<FutureInvestment>("futures"),
    ]);
    setDeposits(deps);
    setStocks(stks);
    setCrypto(cry);
    setFutures(fut);
  }, [setDeposits, setStocks, setCrypto, setFutures]);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await apiRefreshPrices();
      await loadAll();
    } finally {
      setRefreshing(false);
    }
  }, [loadAll]);

  // DEX rows are live-fetched (not stored per-position); deleting removes the tracked address instead.
  const futuresReload = futures.reload;
  const removeFuture = useCallback(async (f: FutureInvestment) => {
    const id = f.source === "MANUAL" ? f.id : (f.sourceConnectionId ?? f.id);
    await apiDelete("futures", id);
    await futuresReload();
  }, [futuresReload]);

  return {
    defaultCurrency, fxRates, loading, refreshing,
    deposits, stocks, crypto, futures, cards, salary,
    changeCurrency, refresh, removeFuture,
  };
}
