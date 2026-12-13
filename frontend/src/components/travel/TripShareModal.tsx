"use client";

import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Lock, Trash2, UserPlus, X } from "lucide-react";
import { type SharePermission, type TripShare, SHARE_SECTIONS, type ShareSection } from "@/types/travel";

async function errorText(res: Response): Promise<string> {
  try {
    const j = await res.json() as { error?: string };
    if (j.error) return j.error;
  } catch { /* not JSON */ }
  return res.status === 404 ? "Not found" : `Request failed (${res.status})`;
}

export function Switch({ checked, onChange, disabled, label }: {
  checked: boolean;
  onChange?: (v: boolean) => void;
  disabled?: boolean;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange?.(!checked)}
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
        checked ? "bg-black dark:bg-white" : "bg-neutral-300 dark:bg-neutral-600"
      }`}
    >
      <span
        className={`inline-block h-4 w-4 transform rounded-full shadow transition-transform duration-200 ${
          checked ? "translate-x-[18px] bg-white dark:bg-black" : "translate-x-0.5 bg-white"
        }`}
      />
    </button>
  );
}

const PERMISSION_LABEL: Record<SharePermission, string> = {
  READ:  "Can view",
  WRITE: "Can view & edit",
};

function PermissionSelect({ value, onChange, disabled }: {
  value: SharePermission; onChange: (v: SharePermission) => void; disabled?: boolean;
}) {
  return (
    <select
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value as SharePermission)}
      className="rounded-md border border-[--color-border] bg-white px-2 py-1 text-xs outline-none focus:border-[--color-primary] dark:bg-neutral-900"
    >
      <option value="READ">{PERMISSION_LABEL.READ}</option>
      <option value="WRITE">{PERMISSION_LABEL.WRITE}</option>
    </select>
  );
}

/** Basic info is always shared; the rest are switches. */
function SectionSwitches({ value, onChange, disabled }: {
  value: Record<ShareSection, boolean>;
  onChange: (section: ShareSection, v: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4">
      <label className="flex items-center gap-2 text-xs" title="Detail and Transport are always shared">
        <Switch checked disabled label="Basic info" />
        <span className="flex items-center gap-1 text-[--color-muted]">
          Basic info <Lock className="h-3 w-3" />
        </span>
      </label>
      {SHARE_SECTIONS.map((s) => (
        <label key={s.id} className="flex items-center gap-2 text-xs">
          <Switch checked={value[s.id]} disabled={disabled} label={s.label}
                  onChange={(v) => onChange(s.id, v)} />
          <span>{s.icon} {s.label}</span>
        </label>
      ))}
    </div>
  );
}

const NO_SECTIONS: Record<ShareSection, boolean> = { expense: false, memories: false, files: false };

export function TripShareModal({ tripId, tripTitle, onClose }: {
  tripId: string; tripTitle: string; onClose: () => void;
}) {
  const [mounted, setMounted]   = useState(false);
  const [shares, setShares]     = useState<TripShare[]>([]);
  const [loading, setLoading]   = useState(true);
  const [error, setError]       = useState<string | null>(null);
  const [busyId, setBusyId]     = useState<string | null>(null);
  const [email, setEmail]       = useState("");
  const [permission, setPermission] = useState<SharePermission>("READ");
  const [sections, setSections] = useState<Record<ShareSection, boolean>>(NO_SECTIONS);
  const [adding, setAdding]     = useState(false);

  useEffect(() => { setMounted(true); }, []);

  const refresh = useCallback(async () => {
    const res = await fetch(`/api/travel/${encodeURIComponent(tripId)}/shares`);
    if (res.ok) setShares(await res.json() as TripShare[]);
    else setError(await errorText(res));
    setLoading(false);
  }, [tripId]);

  useEffect(() => { void refresh(); }, [refresh]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    const target = email.trim();
    if (!target) return;
    setAdding(true);
    setError(null);
    const res = await fetch(`/api/travel/${encodeURIComponent(tripId)}/shares`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: target, permission, ...sections }),
    });
    setAdding(false);
    if (!res.ok) { setError(await errorText(res)); return; }
    setEmail("");
    setPermission("READ");
    setSections(NO_SECTIONS);
    await refresh();
  }

  async function patch(share: TripShare, change: Partial<Pick<TripShare, "permission" | ShareSection>>) {
    setBusyId(share.id);
    setError(null);
    // Optimistic — the switches should feel instant.
    setShares((all) => all.map((s) => (s.id === share.id ? { ...s, ...change } : s)));
    const res = await fetch(`/api/travel/${encodeURIComponent(tripId)}/shares/${encodeURIComponent(share.id)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(change),
    });
    setBusyId(null);
    if (!res.ok) { setError(await errorText(res)); await refresh(); }
  }

  async function remove(share: TripShare) {
    if (!confirm(`Stop sharing “${tripTitle}” with ${share.granteeEmail}?`)) return;
    setBusyId(share.id);
    const res = await fetch(`/api/travel/${encodeURIComponent(tripId)}/shares/${encodeURIComponent(share.id)}`, {
      method: "DELETE",
    });
    setBusyId(null);
    if (!res.ok) { setError(await errorText(res)); return; }
    setShares((all) => all.filter((s) => s.id !== share.id));
  }

  if (!mounted) return null;

  return createPortal(
    <div className="fixed inset-0 z-[10001] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/40 backdrop-blur-sm" onClick={onClose} />
      <div className="relative flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-[--color-border] bg-[--color-surface-raised] shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-[--color-border] px-5 py-4">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold">Share trip</h2>
            <p className="mt-0.5 truncate text-xs text-[--color-muted]">{tripTitle}</p>
          </div>
          <button onClick={onClose} className="rounded-md p-1 text-[--color-muted] hover:bg-[--color-border]/50">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
          {/* Add person */}
          <form onSubmit={add} className="space-y-3 rounded-lg border border-[--color-border] bg-[--color-surface] p-3">
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="Email of a registered user"
                maxLength={255}
                className="min-w-0 flex-1 rounded-md border border-[--color-border] bg-[--color-surface-raised] px-3 py-1.5 text-sm outline-none focus:border-[--color-primary]"
              />
              <PermissionSelect value={permission} onChange={setPermission} />
              <button
                type="submit"
                disabled={adding || !email.trim()}
                className="flex items-center gap-1.5 rounded-md bg-[--color-primary] px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
              >
                <UserPlus className="h-3.5 w-3.5" /> {adding ? "Sharing…" : "Share"}
              </button>
            </div>
            <SectionSwitches value={sections} onChange={(s, v) => setSections((p) => ({ ...p, [s]: v }))} />
            <p className="text-[11px] text-[--color-muted]">
              Basic info (Detail + Transport) is always shared. “Can view &amp; edit” lets them change the trip
              and any section you switch on — they can never delete the trip, re-share it or change Allow Chat.
            </p>
          </form>

          {error && (
            <div className="flex items-start justify-between gap-2 rounded-md border border-red-500/30 bg-red-500/5 px-3 py-2">
              <p className="text-xs text-red-500">{error}</p>
              <button onClick={() => setError(null)} className="text-red-500"><X className="h-3.5 w-3.5" /></button>
            </div>
          )}

          {/* People with access */}
          <div className="space-y-2">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-[--color-muted]">People with access</p>
            {loading ? (
              <p className="text-xs text-[--color-muted]">Loading…</p>
            ) : shares.length === 0 ? (
              <p className="text-xs text-[--color-muted]">Only you can see this trip.</p>
            ) : (
              <ul className="divide-y divide-[--color-border] rounded-lg border border-[--color-border]">
                {shares.map((s) => (
                  <li key={s.id} className="space-y-2.5 px-3 py-3">
                    <div className="flex items-center gap-2">
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[--color-primary]/10 text-xs font-semibold uppercase text-[--color-primary]">
                        {s.granteeEmail.charAt(0)}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-sm">{s.granteeEmail}</span>
                      <PermissionSelect value={s.permission} disabled={busyId === s.id}
                                        onChange={(v) => void patch(s, { permission: v })} />
                      <button onClick={() => void remove(s)} disabled={busyId === s.id} title="Stop sharing"
                              className="rounded-md p-1.5 text-[--color-muted] hover:bg-red-500/10 hover:text-red-500 disabled:opacity-40">
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <div className="pl-9">
                      <SectionSwitches
                        value={{ expense: s.expense, memories: s.memories, files: s.files }}
                        disabled={busyId === s.id}
                        onChange={(sec, v) => void patch(s, { [sec]: v })}
                      />
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
