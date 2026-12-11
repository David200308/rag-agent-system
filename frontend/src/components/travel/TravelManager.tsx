"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import dynamic from "next/dynamic";
import { Plus, Pencil, Trash2, MapPin, X, BarChart2, Maximize2, Share2, LogOut, Users } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { TravelFilesTab } from "./TravelFilesTab";
import { TravelMemoryTab } from "./TravelMemoryTab";
import { TripShareModal } from "./TripShareModal";
import { FlightCard, useTripFlights } from "./FlightCard";
import {
  type TravelRecord, type TransportType, type RichExpenseEntry, type TripExpenseData,
  TRANSPORT_TYPES, TRANSPORT_LABELS, TRANSPORT_EMOJI,
  CITY_LOOKUP, TRIP_COLORS, tripDays,
  parseTripExpenseData, buildDateGroups, newExpenseEntry,
  type SharedTripDto, sharedTripToRecord, canEditTrip,
} from "@/types/travel";

const TravelMap = dynamic(() => import("./TravelMapView"), { ssr: false });

// ── API helpers ────────────────────────────────────────────────────────────────

async function apiList(): Promise<TravelRecord[]> {
  const res = await fetch("/api/travel");
  if (!res.ok) return [];
  return res.json() as Promise<TravelRecord[]>;
}

async function apiListShared(): Promise<TravelRecord[]> {
  const res = await fetch("/api/travel/shared");
  if (!res.ok) return [];
  return (await res.json() as SharedTripDto[]).map(sharedTripToRecord);
}

async function apiLeave(id: string): Promise<void> {
  await fetch(`/api/travel/${encodeURIComponent(id)}/membership`, { method: "DELETE" });
}

async function apiCreate(body: object): Promise<TravelRecord> {
  const res = await fetch("/api/travel", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(await res.text());
  return res.json() as Promise<TravelRecord>;
}

async function apiUpdate(id: string, body: object): Promise<TravelRecord> {
  const res = await fetch(`/api/travel/${id}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(await res.text());
  return res.json() as Promise<TravelRecord>;
}

async function apiDelete(id: string): Promise<void> {
  await fetch(`/api/travel/${id}`, { method: "DELETE" });
}

async function apiGetExpenses(id: string): Promise<unknown[]> {
  const res = await fetch(`/api/travel/${id}/expenses`);
  if (!res.ok) return [];
  return res.json() as Promise<unknown[]>;
}

// ── Shared styles ──────────────────────────────────────────────────────────────

const inputCls =
  "w-full rounded-md border border-[--color-border] bg-[--color-surface] px-3 py-1.5 text-sm " +
  "outline-none focus:border-[--color-primary] focus:ring-1 focus:ring-[--color-primary]/30";

const selectCls =
  "w-full rounded-md border border-[--color-border] bg-white dark:bg-neutral-900 px-3 py-1.5 text-sm " +
  "outline-none focus:border-[--color-primary] focus:ring-1 focus:ring-[--color-primary]/30 " +
  "cursor-pointer appearance-none";

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <label className="text-xs text-[--color-muted]">{label}</label>
      {children}
    </div>
  );
}

// ── City autocomplete ──────────────────────────────────────────────────────────

const CITY_NAMES = Object.keys(CITY_LOOKUP).sort();

function CityInput({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const filtered = value.length >= 1
    ? CITY_NAMES.filter((c) => c.toLowerCase().includes(value.toLowerCase()) && c !== value).slice(0, 8)
    : [];

  useEffect(() => {
    const h = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, []);

  return (
    <div ref={ref} className="relative">
      <input
        className={inputCls}
        value={value}
        placeholder="e.g. Tokyo"
        autoComplete="off"
        onChange={(e) => { onChange(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
      />
      {open && filtered.length > 0 && (
        <ul className="absolute z-50 mt-1 w-full rounded-md border border-[--color-border] bg-white dark:bg-neutral-900 py-1 shadow-lg max-h-48 overflow-y-auto">
          {filtered.map((c) => (
            <li
              key={c}
              className="cursor-pointer px-3 py-1.5 text-sm hover:bg-[--color-border]/50"
              onMouseDown={(e) => { e.preventDefault(); onChange(c); setOpen(false); }}
            >
              {c} <span className="text-[--color-muted] text-xs">— {CITY_LOOKUP[c]?.country}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ── Stop row in form ──────────────────────────────────────────────────────────

interface StopDraft {
  city:         string;
  country:      string;
  lat:          string;
  lon:          string;
  transport:    TransportType | "";
  flightNumber: string;
  flightDate:   string;
  remindHours:  string;
  seatNumber:   string;
  transfers:    TransferDraft[];
  notes:        string;
}

interface TransferDraft {
  city:         string;
  country:      string;
  flightNumber: string;
  flightDate:   string;
  remindHours:  string;
  seatNumber:   string;
}

function emptyStop(): StopDraft {
  return { city: "", country: "", lat: "", lon: "", transport: "", flightNumber: "", flightDate: "", remindHours: "", seatNumber: "", transfers: [], notes: "" };
}

function emptyTransfer(): TransferDraft {
  return { city: "", country: "", flightNumber: "", flightDate: "", remindHours: "", seatNumber: "" };
}

const REMIND_OPTIONS = [1, 2, 3, 4, 6, 12, 24, 48, 72];

/** Date and reminder for one flight; shown once a flight number is entered. */
function FlightScheduleFields({ date, remindHours, onChange }: {
  date: string; remindHours: string;
  onChange: (patch: { flightDate?: string; remindHours?: string }) => void;
}) {
  return (
    <div className="grid grid-cols-2 gap-2">
      <Field label="Flight Date">
        <input
          className={inputCls}
          type="date"
          value={date}
          onChange={(e) => onChange({ flightDate: e.target.value })}
        />
      </Field>
      <Field label="Remind me">
        <select className={selectCls} value={remindHours} onChange={(e) => onChange({ remindHours: e.target.value })}>
          <option value="">No reminder</option>
          {REMIND_OPTIONS.map((h) => (
            <option key={h} value={h}>{h} hour{h === 1 ? "" : "s"} before</option>
          ))}
        </select>
      </Field>
    </div>
  );
}

function TransferRow({
  transfer, index, isPlane, onChange, onRemove,
}: {
  transfer: TransferDraft; index: number; isPlane: boolean;
  onChange: (t: TransferDraft) => void; onRemove: () => void;
}) {
  const handleCityChange = (city: string) => {
    const lookup = CITY_LOOKUP[city];
    onChange({ ...transfer, city, country: lookup ? lookup.country : transfer.country });
  };

  return (
    <div className="rounded-md border border-dashed border-[--color-border] p-2 space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-medium text-[--color-muted]">
          Transfer {index + 1} · connection only, not visited
        </span>
        <button onClick={onRemove} className="text-[--color-muted] hover:text-red-400 p-0.5 rounded">
          <X className="h-3 w-3" />
        </button>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Field label="Transfer City *">
          <CityInput value={transfer.city} onChange={handleCityChange} />
        </Field>
        <Field label="Country">
          <input
            className={inputCls}
            value={transfer.country}
            placeholder="e.g. Qatar"
            onChange={(e) => onChange({ ...transfer, country: e.target.value })}
          />
        </Field>
      </div>
      <div className="grid grid-cols-2 gap-2">
        {isPlane && (
          <Field label="Onward Flight">
            <input
              className={inputCls}
              placeholder="e.g. QR115"
              value={transfer.flightNumber}
              onChange={(e) => onChange({ ...transfer, flightNumber: e.target.value })}
            />
          </Field>
        )}
        <Field label="Onward Seat">
          <input
            className={inputCls}
            placeholder="e.g. 32K"
            value={transfer.seatNumber}
            onChange={(e) => onChange({ ...transfer, seatNumber: e.target.value })}
          />
        </Field>
      </div>
      {isPlane && transfer.flightNumber && (
        <FlightScheduleFields
          date={transfer.flightDate}
          remindHours={transfer.remindHours}
          onChange={(patch) => onChange({ ...transfer, ...patch })}
        />
      )}
    </div>
  );
}

function StopRow({
  stop, index, isFirst, onChange, onRemove,
}: {
  stop: StopDraft; index: number; isFirst: boolean;
  onChange: (s: StopDraft) => void; onRemove: () => void;
}) {
  const handleCityChange = (city: string) => {
    const lookup = CITY_LOOKUP[city];
    if (lookup) {
      onChange({ ...stop, city, country: lookup.country, lat: String(lookup.lat), lon: String(lookup.lon) });
    } else {
      onChange({ ...stop, city });
    }
  };

  return (
    <div className="rounded-lg border border-[--color-border] bg-[--color-surface] p-3 space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-[--color-muted]">
          Stop {index + 1}{isFirst ? " (origin)" : ""}
        </span>
        {!isFirst && (
          <button onClick={onRemove} className="text-[--color-muted] hover:text-red-400 p-0.5 rounded">
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {!isFirst && (
        <Field label="Transport to here">
          <select
            className={selectCls}
            value={stop.transport}
            onChange={(e) => onChange({ ...stop, transport: e.target.value as TransportType | "" })}
          >
            <option value="">— select —</option>
            {TRANSPORT_TYPES.map((t) => (
              <option key={t} value={t}>{TRANSPORT_EMOJI[t]} {TRANSPORT_LABELS[t]}</option>
            ))}
          </select>
        </Field>
      )}

      {!isFirst && stop.transport && (
        <div className="grid grid-cols-2 gap-2">
          {stop.transport === "PLANE" && (
            <Field label="Flight Number">
              <input
                className={inputCls}
                placeholder="e.g. CX725"
                value={stop.flightNumber}
                onChange={(e) => onChange({ ...stop, flightNumber: e.target.value })}
              />
            </Field>
          )}
          <Field label="Seat Number">
            <input
              className={inputCls}
              placeholder="e.g. 12A"
              value={stop.seatNumber}
              onChange={(e) => onChange({ ...stop, seatNumber: e.target.value })}
            />
          </Field>
        </div>
      )}

      {!isFirst && stop.transport === "PLANE" && stop.flightNumber && (
        <FlightScheduleFields
          date={stop.flightDate}
          remindHours={stop.remindHours}
          onChange={(patch) => onChange({ ...stop, ...patch })}
        />
      )}

      {!isFirst && stop.transport && (
        <div className="space-y-2">
          {stop.transfers.map((t, ti) => (
            <TransferRow
              key={ti}
              transfer={t}
              index={ti}
              isPlane={stop.transport === "PLANE"}
              onChange={(nt) => {
                const transfers = [...stop.transfers];
                transfers[ti] = nt;
                onChange({ ...stop, transfers });
              }}
              onRemove={() => onChange({ ...stop, transfers: stop.transfers.filter((_, j) => j !== ti) })}
            />
          ))}
          <button
            type="button"
            onClick={() => onChange({ ...stop, transfers: [...stop.transfers, emptyTransfer()] })}
            className="flex items-center gap-1 text-[11px] text-[--color-muted] hover:text-[--color-foreground]"
          >
            <Plus className="h-3 w-3" /> Add transfer (layover city)
          </button>
        </div>
      )}

      <div className="grid grid-cols-2 gap-2">
        <Field label="City *">
          <CityInput value={stop.city} onChange={handleCityChange} />
        </Field>
        <Field label="Country *">
          <input
            className={inputCls}
            value={stop.country}
            placeholder="e.g. Japan"
            onChange={(e) => onChange({ ...stop, country: e.target.value })}
          />
        </Field>
      </div>
    </div>
  );
}

// ── Modal ──────────────────────────────────────────────────────────────────────

function Modal({ title, onClose, children }: {
  title: string; onClose: () => void; children: React.ReactNode;
}) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);
  if (!mounted) return null;
  return createPortal(
    <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/20 backdrop-blur-sm p-4">
      <div className="w-full max-w-lg rounded-xl border border-[--color-border] bg-[--color-surface-raised] p-6 shadow-xl max-h-[90vh] overflow-y-auto">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-sm font-semibold">{title}</h2>
          <button onClick={onClose} className="rounded-md p-1 text-[--color-muted] hover:bg-[--color-border]/50">
            <X className="h-4 w-4" />
          </button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}

// ── Trip form ──────────────────────────────────────────────────────────────────

interface TripDraft {
  title:     string;
  startDate: string;
  endDate:   string;
  notes:     string;
  stops:     StopDraft[];
}

function emptyTrip(): TripDraft {
  return { title: "", startDate: "", endDate: "", notes: "", stops: [emptyStop(), emptyStop()] };
}

function draftFromRecord(r: TravelRecord): TripDraft {
  return {
    title:     r.title,
    startDate: r.startDate,
    endDate:   r.endDate,
    notes:     r.notes ?? "",
    stops: r.stops.map((s) => ({
      city:         s.city,
      country:      s.country,
      lat:          String(s.lat),
      lon:          String(s.lon),
      transport:    (s.transport ?? "") as TransportType | "",
      flightNumber: s.flightNumber ?? "",
      flightDate:   s.flightDate ?? "",
      remindHours:  s.flightRemindHours ? String(s.flightRemindHours) : "",
      seatNumber:   s.seatNumber ?? "",
      transfers:    (s.transfers ?? []).map((t) => ({
        city:         t.city,
        country:      t.country ?? "",
        flightNumber: t.flightNumber ?? "",
        flightDate:   t.flightDate ?? "",
        remindHours:  t.flightRemindHours ? String(t.flightRemindHours) : "",
        seatNumber:   t.seatNumber ?? "",
      })),
      notes:        s.notes ?? "",
    })),
  };
}

function draftToPayload(d: TripDraft) {
  return {
    title:     d.title,
    startDate: d.startDate,
    endDate:   d.endDate,
    notes:     d.notes || null,
    stops: d.stops.map((s) => ({
      city:         s.city,
      country:      s.country,
      lat:          parseFloat(s.lat) || 0,
      lon:          parseFloat(s.lon) || 0,
      transport:    s.transport || null,
      flightNumber: s.flightNumber || null,
      flightDate:   (s.transport === "PLANE" && s.flightNumber && s.flightDate) || null,
      flightRemindHours: (s.transport === "PLANE" && s.flightNumber && Number(s.remindHours)) || null,
      seatNumber:   s.seatNumber || null,
      // Transfers only make sense with a transport mode; blank-city rows are dropped.
      transfers:    s.transport
        ? s.transfers
            .filter((t) => t.city.trim())
            .map((t) => ({
              city:         t.city.trim(),
              country:      t.country.trim() || null,
              flightNumber: (s.transport === "PLANE" && t.flightNumber) || null,
              flightDate:   (s.transport === "PLANE" && t.flightNumber && t.flightDate) || null,
              flightRemindHours: (s.transport === "PLANE" && t.flightNumber && Number(t.remindHours)) || null,
              seatNumber:   t.seatNumber || null,
            }))
        : [],
      notes:        s.notes || null,
    })),
  };
}

function TripForm({
  initial, onSave, onCancel, saving,
}: {
  initial: TripDraft; onSave: (d: TripDraft) => void; onCancel: () => void; saving: boolean;
}) {
  const [f, setF] = useState(initial);

  const updateStop = (i: number, s: StopDraft) => {
    setF((p) => { const stops = [...p.stops]; stops[i] = s; return { ...p, stops }; });
  };

  const addStop = () => setF((p) => ({ ...p, stops: [...p.stops, emptyStop()] }));

  const removeStop = (i: number) =>
    setF((p) => ({ ...p, stops: p.stops.filter((_, idx) => idx !== i) }));

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => { e.preventDefault(); onSave(f); }}
    >
      <Field label="Trip Title *">
        <input
          className={inputCls}
          required
          placeholder="e.g. Europe 2026"
          value={f.title}
          onChange={(e) => setF((p) => ({ ...p, title: e.target.value }))}
        />
      </Field>

      <div className="grid grid-cols-2 gap-3">
        <Field label="Start Date *">
          <input
            className={inputCls}
            type="date"
            required
            value={f.startDate}
            onChange={(e) => setF((p) => ({ ...p, startDate: e.target.value }))}
          />
        </Field>
        <Field label="End Date *">
          <input
            className={inputCls}
            type="date"
            required
            value={f.endDate}
            onChange={(e) => setF((p) => ({ ...p, endDate: e.target.value }))}
          />
        </Field>
      </div>

      <div>
        <p className="text-xs text-[--color-muted] mb-2">
          Stops — add each city in order, with how you got there
        </p>
        <div className="flex flex-col gap-2">
          {f.stops.map((s, i) => (
            <StopRow
              key={i}
              index={i}
              stop={s}
              isFirst={i === 0}
              onChange={(ns) => updateStop(i, ns)}
              onRemove={() => removeStop(i)}
            />
          ))}
        </div>
        <button
          type="button"
          onClick={addStop}
          className="mt-2 flex items-center gap-1.5 text-xs text-[--color-primary] hover:underline"
        >
          <Plus className="h-3 w-3" /> Add stop
        </button>
      </div>

      <Field label="Notes">
        <textarea
          className={`${inputCls} resize-none`}
          rows={2}
          placeholder="Optional notes about this trip"
          value={f.notes}
          onChange={(e) => setF((p) => ({ ...p, notes: e.target.value }))}
        />
      </Field>

      <div className="flex justify-end gap-2 pt-1">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>Cancel</Button>
        <Button type="submit" size="sm" disabled={saving}>{saving ? "Saving…" : "Save"}</Button>
      </div>
    </form>
  );
}

// ── Trip card ──────────────────────────────────────────────────────────────────

function SharedBadge({ record }: { record: TravelRecord }) {
  if (!record.shared) return null;
  const edit = record.shared.permission === "WRITE";
  return (
    <span
      className="inline-flex items-center gap-1 rounded-full bg-[--color-border]/60 px-2 py-0.5 text-[10px] font-medium text-[--color-muted]"
      title={record.shared.ownerEmail ? `Shared by ${record.shared.ownerEmail}` : "Shared with you"}
    >
      <Users className="h-2.5 w-2.5" />
      {edit ? "Can edit" : "View only"}
    </span>
  );
}

function TripCard({
  record, color, selected, onSelect, onEdit, onDelete,
}: {
  record: TravelRecord; color: string; selected: boolean;
  onSelect: () => void; onEdit: () => void; onDelete: () => void;
}) {
  const shared = !!record.shared;
  const days  = tripDays(record);
  const year  = record.startDate.slice(0, 4);
  const stops = record.stops;

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onSelect}
      onKeyDown={(e) => { if (e.key === "Enter") onSelect(); }}
      className={`group relative rounded-xl border cursor-pointer transition-all outline-none ${
        selected
          ? "border-[--color-primary] ring-1 ring-[--color-primary]/30"
          : "border-[--color-border] hover:border-[--color-border]"
      } bg-[--color-surface-raised] p-4`}
    >
      {/* Color accent */}
      <div className="absolute left-0 top-4 w-1 rounded-r-full h-8" style={{ backgroundColor: color }} />

      <div className="flex items-start justify-between gap-2 pl-3">
        <div className="min-w-0 flex-1">
          <p className="font-medium text-sm truncate">{record.title}</p>
          <p className="text-xs text-[--color-muted] mt-0.5">
            {year} · {days} day{days !== 1 ? "s" : ""}
          </p>
          {shared && (
            <div className="mt-1.5 flex min-w-0 items-center gap-1.5">
              <SharedBadge record={record} />
              {record.shared?.ownerEmail && (
                <span className="truncate text-[10px] text-[--color-muted]">by {record.shared.ownerEmail}</span>
              )}
            </div>
          )}
        </div>
        <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
          {canEditTrip(record) && (
            <Button
              size="icon" variant="ghost" className="h-6 w-6"
              onClick={(e) => { e.stopPropagation(); onEdit(); }}
              title="Edit"
            >
              <Pencil className="h-3 w-3" />
            </Button>
          )}
          <Button
            size="icon" variant="ghost" className="h-6 w-6"
            onClick={(e) => { e.stopPropagation(); onDelete(); }}
            title={shared ? "Remove from my list" : "Delete"}
          >
            {shared
              ? <LogOut className="h-3 w-3 text-[--color-muted]" />
              : <Trash2 className="h-3 w-3 text-red-400" />}
          </Button>
        </div>
      </div>

      {/* Route pills */}
      {stops.length > 0 && (
        <div className="mt-3 pl-3 flex flex-wrap items-center gap-1 text-xs">
          {stops.map((s, i) => (
            <span key={i} className="flex items-center gap-1">
              {i > 0 && s.transport && (
                <span className="text-[--color-muted] text-[11px]" title={TRANSPORT_LABELS[s.transport]}>
                  {TRANSPORT_EMOJI[s.transport]}
                </span>
              )}
              <span
                className="inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 font-medium"
                style={{ backgroundColor: `${color}20`, color }}
              >
                <MapPin className="h-2.5 w-2.5" />
                {s.city}
              </span>
            </span>
          ))}
        </div>
      )}

      {record.notes && (
        <p className="mt-2 pl-3 text-xs text-[--color-muted] line-clamp-2">{record.notes}</p>
      )}
    </div>
  );
}

// ── Legend ─────────────────────────────────────────────────────────────────────

function Legend() {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[--color-muted] px-4 py-2 border-b border-[--color-border]">
      <span className="font-medium text-xs">Transport:</span>
      <span className="flex items-center gap-1">
        <span style={{ display: "inline-block", width: 20, borderBottom: "2px dashed #6b7280" }} /> ✈ Plane
      </span>
      <span className="flex items-center gap-1">
        <span style={{ display: "inline-block", width: 20, borderBottom: "2px solid #6b7280" }} /> 🚆 Train
      </span>
      <span className="flex items-center gap-1">
        <span style={{ display: "inline-block", width: 20, borderBottom: "2px dotted #6b7280" }} /> ⛴ Ferry
      </span>
      <span className="flex items-center gap-1">
        <span style={{ display: "inline-block", width: 20, borderBottom: "2px solid #6b7280" }} /> 🚌/🚗/🚶 Land
      </span>
    </div>
  );
}

// ── Expense components ─────────────────────────────────────────────────────────

const tinyInput =
  "w-full rounded border border-[--color-border] bg-[--color-surface] px-1.5 py-1 text-xs " +
  "outline-none focus:border-[--color-primary]";

const COMMON_CURRENCIES = [
  "HKD", "USD", "EUR", "GBP", "JPY", "CNY", "TWD",
  "SGD", "KRW", "THB", "MYR", "AUD", "CAD", "CHF",
];

interface FinancialCard { id: string; name: string }

function CardMultiSelect({
  selected, options, onChange,
}: {
  selected: string[]; options: FinancialCard[]; onChange: (v: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [dropPos, setDropPos] = useState<{ top: number; left: number; width: number } | null>(null);
  const btnRef  = useRef<HTMLButtonElement>(null);
  const dropRef = useRef<HTMLDivElement>(null);
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);

  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!btnRef.current?.contains(t) && !dropRef.current?.contains(t)) {
        setOpen(false);
      }
    };
    // use "click" (not "mousedown") so checkbox onChange fires before the close handler
    document.addEventListener("click", h);
    return () => document.removeEventListener("click", h);
  }, [open]);

  const handleToggle = () => {
    if (!open && btnRef.current) {
      const rect = btnRef.current.getBoundingClientRect();
      setDropPos({ top: rect.bottom + 4, left: rect.left, width: Math.max(rect.width, 180) });
    }
    setOpen((o) => !o);
  };

  const toggle = (id: string) =>
    onChange(selected.includes(id) ? selected.filter((c) => c !== id) : [...selected, id]);

  const selectedNames = selected
    .map((id) => options.find((o) => o.id === id)?.name ?? id)
    .join(", ");

  const label = selected.length === 0 ? "Select cards" : selectedNames;

  const dropdown = open && mounted && dropPos ? createPortal(
    <div
      ref={dropRef}
      style={{ position: "fixed", top: dropPos.top, left: dropPos.left, minWidth: dropPos.width, zIndex: 99999 }}
      className="rounded-md border border-[--color-border] bg-white dark:bg-neutral-900 shadow-xl py-1 max-h-48 overflow-y-auto"
    >
      {options.length === 0 ? (
        <p className="px-3 py-2 text-xs text-[--color-muted]">No cards in financial section</p>
      ) : (
        options.map((card) => (
          <label
            key={card.id}
            className="flex items-center gap-2 px-3 py-1.5 text-xs cursor-pointer hover:bg-[--color-border]/30 whitespace-nowrap"
          >
            <input
              type="checkbox"
              checked={selected.includes(card.id)}
              onChange={() => toggle(card.id)}
              className="cursor-pointer"
            />
            {card.name}
          </label>
        ))
      )}
    </div>,
    document.body,
  ) : null;

  return (
    <div className="w-full">
      <button
        ref={btnRef}
        type="button"
        onClick={handleToggle}
        className={`${tinyInput} text-left flex items-center justify-between gap-1 cursor-pointer`}
      >
        <span className={`truncate ${selected.length === 0 ? "text-[--color-muted]" : ""}`}>{label}</span>
        <span className="text-[--color-muted] text-[10px] shrink-0">▾</span>
      </button>
      {dropdown}
    </div>
  );
}

function ExpenseEntryRow({
  entry, currencies, cards, primaryCur, onChange, onRemove, hideCards = false,
}: {
  entry: RichExpenseEntry; currencies: string[]; cards: FinancialCard[]; primaryCur: string | undefined;
  onChange: (e: RichExpenseEntry) => void; onRemove: () => void; hideCards?: boolean;
}) {
  return (
    <tr className="border-t border-[--color-border]/50">
      <td className="px-2 py-1">
        <input
          className={tinyInput}
          placeholder="Item name"
          value={entry.name}
          onChange={(e) => onChange({ ...entry, name: e.target.value })}
        />
      </td>
      {currencies.map((c) => (
        <td key={c} className="px-2 py-1">
          <input
            className={`${tinyInput} text-right`}
            type="number"
            min="0"
            step="0.01"
            placeholder="0"
            value={entry.amounts[c] ?? ""}
            onChange={(ev) => {
              const v = parseFloat(ev.target.value);
              const amounts = { ...entry.amounts };
              if (isNaN(v) || ev.target.value === "") { delete amounts[c]; } else { amounts[c] = v; }
              onChange({ ...entry, amounts });
            }}
          />
        </td>
      ))}
      <td className="px-2 py-1">
        <input
          className={`${tinyInput} text-right`}
          type="number"
          min="0"
          step="0.01"
          placeholder="0"
          value={entry.cashback || ""}
          onChange={(e) => onChange({ ...entry, cashback: parseFloat(e.target.value) || 0 })}
          title={primaryCur ? `Cashback in ${primaryCur}` : "Cashback"}
        />
      </td>
      {!hideCards && <td className="px-2 py-1 min-w-[120px]">
        <CardMultiSelect
          selected={entry.creditCards}
          options={cards}
          onChange={(v) => onChange({ ...entry, creditCards: v })}
        />
      </td>}
      <td className="px-2 py-1">
        <button onClick={onRemove} className="text-[--color-muted] hover:text-red-400 p-0.5">
          <X className="h-3 w-3" />
        </button>
      </td>
    </tr>
  );
}

function ExpenseTable({
  currencies, cards, entries, primaryCur, onUpdate, onRemove, hideCards = false,
}: {
  currencies: string[]; cards: FinancialCard[]; entries: RichExpenseEntry[]; primaryCur: string | undefined;
  onUpdate: (id: string, e: RichExpenseEntry) => void; onRemove: (id: string) => void; hideCards?: boolean;
}) {
  if (entries.length === 0) return null;
  return (
    <div className="overflow-x-auto rounded-lg border border-[--color-border]">
      <table className="min-w-full text-xs">
        <thead className="bg-[--color-surface]/80">
          <tr>
            <th className="text-left px-2 py-1.5 text-[--color-muted] font-medium min-w-[110px]">Name</th>
            {currencies.map((c) => (
              <th key={c} className="text-right px-2 py-1.5 text-[--color-muted] font-medium min-w-[70px]">{c}</th>
            ))}
            <th className="text-right px-2 py-1.5 text-[--color-muted] font-medium min-w-[80px]">
              Cashback{primaryCur ? ` (${primaryCur})` : ""}
            </th>
            {!hideCards && <th className="text-left px-2 py-1.5 text-[--color-muted] font-medium min-w-[120px]">Card</th>}
            <th className="w-6" />
          </tr>
        </thead>
        <tbody>
          {entries.map((entry) => (
            <ExpenseEntryRow
              key={entry.id}
              entry={entry}
              currencies={currencies}
              cards={cards}
              primaryCur={primaryCur}
              onChange={(e) => onUpdate(entry.id, e)}
              onRemove={() => onRemove(entry.id)}
              hideCards={hideCards}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function emptyExpenseData(): TripExpenseData {
  return { __v: 2, currencies: [], defaultCurrency: "", itemExpenses: [], dateExpenses: [] };
}

function ExpenseTab({
  record, onSaved, cachedExpenses, onExpensesLoaded, readOnly = false,
}: {
  record: TravelRecord; onSaved: () => void; readOnly?: boolean;
  cachedExpenses: unknown[] | undefined;
  onExpensesLoaded: (id: string, expenses: unknown[]) => void;
}) {
  const [expenses, setExpenses]       = useState<unknown[] | null>(cachedExpenses ?? null);
  const [loadingExpenses, setLoadingExpenses] = useState(cachedExpenses === undefined);
  const [data, setData]               = useState<TripExpenseData>(emptyExpenseData);
  const [saving, setSaving]           = useState(false);
  const [availableCards, setAvailableCards] = useState<FinancialCard[]>([]);

  // Card ids are the owner's financial records: never shown on (or fetched for) a shared trip.
  const hideCards = !!record.shared;

  useEffect(() => {
    if (hideCards) return;
    fetch("/api/financial?type=cards")
      .then((r) => r.ok ? r.json() as Promise<{ id: string; cardName: string }[]> : [])
      .then((list) => setAvailableCards(list.map((c) => ({ id: c.id, name: c.cardName }))))
      .catch(() => {});
  }, [hideCards]);

  // Expenses are omitted from the trip list payload — fetch on demand the first time
  // this tab is opened for a trip, then reuse the parent-level cache thereafter.
  useEffect(() => {
    if (cachedExpenses !== undefined) {
      setExpenses(cachedExpenses);
      setLoadingExpenses(false);
      return;
    }
    let cancelled = false;
    setLoadingExpenses(true);
    apiGetExpenses(record.id).then((fetched) => {
      if (cancelled) return;
      setExpenses(fetched);
      onExpensesLoaded(record.id, fetched);
      setLoadingExpenses(false);
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [record.id]);

  useEffect(() => {
    if (expenses === null) return;
    const existing = parseTripExpenseData(expenses);
    const currencies = existing?.currencies ?? [];
    setData({
      __v: 2,
      currencies,
      defaultCurrency: existing?.defaultCurrency ?? currencies[0] ?? "",
      itemExpenses:    existing?.itemExpenses ?? [],
      dateExpenses:    buildDateGroups(record.startDate, record.endDate, existing?.dateExpenses ?? []),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [record.id, expenses]);

  async function save() {
    setSaving(true);
    try {
      await apiUpdate(record.id, { expenses: [data] });
      onExpensesLoaded(record.id, [data]);
      onSaved();
    } finally {
      setSaving(false);
    }
  }

  function addCurrency(c: string) {
    if (!c || data.currencies.includes(c)) return;
    setData((d) => ({
      ...d,
      currencies: [...d.currencies, c],
      defaultCurrency: d.defaultCurrency || c,
    }));
  }

  function removeCurrency(c: string) {
    setData((d) => {
      const next = d.currencies.filter((x) => x !== c);
      return {
        ...d,
        currencies: next,
        defaultCurrency: d.defaultCurrency === c ? (next[0] ?? "") : d.defaultCurrency,
      };
    });
  }

  function setDefaultCurrency(c: string) {
    setData((d) => ({ ...d, defaultCurrency: c }));
  }

  function addItem() {
    setData((d) => ({ ...d, itemExpenses: [...d.itemExpenses, newExpenseEntry()] }));
  }

  function updateItem(id: string, e: RichExpenseEntry) {
    setData((d) => ({ ...d, itemExpenses: d.itemExpenses.map((x) => x.id === id ? e : x) }));
  }

  function removeItem(id: string) {
    setData((d) => ({ ...d, itemExpenses: d.itemExpenses.filter((x) => x.id !== id) }));
  }

  function addDateEntry(date: string) {
    setData((d) => ({
      ...d,
      dateExpenses: d.dateExpenses.map((g) =>
        g.date === date ? { ...g, entries: [...g.entries, newExpenseEntry()] } : g,
      ),
    }));
  }

  function updateDateEntry(date: string, id: string, e: RichExpenseEntry) {
    setData((d) => ({
      ...d,
      dateExpenses: d.dateExpenses.map((g) =>
        g.date === date ? { ...g, entries: g.entries.map((x) => x.id === id ? e : x) } : g,
      ),
    }));
  }

  function removeDateEntry(date: string, id: string) {
    setData((d) => ({
      ...d,
      dateExpenses: d.dateExpenses.map((g) =>
        g.date === date ? { ...g, entries: g.entries.filter((x) => x.id !== id) } : g,
      ),
    }));
  }

  // Compute totals
  const allEntries = [...data.itemExpenses, ...data.dateExpenses.flatMap((g) => g.entries)];
  const totalsByCur: Record<string, number> = {};
  let totalCashback = 0;
  for (const entry of allEntries) {
    for (const [c, amt] of Object.entries(entry.amounts)) {
      totalsByCur[c] = (totalsByCur[c] ?? 0) + amt;
    }
    totalCashback += entry.cashback;
  }
  const primaryCur = data.defaultCurrency || data.currencies[0];
  const netTotal   = primaryCur ? (totalsByCur[primaryCur] ?? 0) - totalCashback : null;

  const availableCurrencies = COMMON_CURRENCIES.filter((c) => !data.currencies.includes(c));

  if (loadingExpenses) {
    return <p className="text-xs text-[--color-muted] px-1 py-2">Loading expenses…</p>;
  }

  return (
    // A disabled fieldset turns every input/select/button inside read-only in one go.
    <fieldset disabled={readOnly} className="flex min-w-0 flex-col gap-4">
      {readOnly && (
        <p className="rounded-md bg-[--color-border]/40 px-3 py-1.5 text-xs text-[--color-muted]">
          View only — shared with you without edit permission.
        </p>
      )}
      {/* Currencies — inline with click-to-set-default */}
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-xs text-[--color-muted] shrink-0">Currencies tracked</span>
        {data.currencies.length === 0 && (
          <span className="text-xs text-[--color-muted]">none</span>
        )}
        {data.currencies.map((c) => {
          const isDefault = c === primaryCur;
          return (
            <span
              key={c}
              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium border ${
                isDefault
                  ? "bg-[--color-primary]/10 border-[--color-primary]/40 text-[--color-primary]"
                  : "bg-[--color-border]/60 border-transparent text-[--color-fg]"
              }`}
            >
              <button
                onClick={() => setDefaultCurrency(c)}
                title={isDefault ? "Default currency" : "Set as default"}
                className={`leading-none ${isDefault ? "opacity-80" : "opacity-30 hover:opacity-70"}`}
              >
                {isDefault ? "●" : "○"}
              </button>
              {c}
              <button onClick={() => removeCurrency(c)} className="text-[--color-muted] hover:text-red-400">
                <X className="h-2.5 w-2.5" />
              </button>
            </span>
          );
        })}
        {!readOnly && <select
          className="ml-auto text-xs border border-[--color-border] rounded px-1.5 py-0.5 bg-[--color-surface] cursor-pointer outline-none focus:border-[--color-primary]"
          value=""
          onChange={(e) => { if (e.target.value) addCurrency(e.target.value); }}
        >
          <option value="">+ Currency</option>
          {availableCurrencies.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>}
      </div>

      {data.currencies.length > 0 && (
        <>
          {/* Item expenses */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <p className="text-xs font-semibold text-[--color-muted] uppercase tracking-wide">Pre-trip / Fixed</p>
{!readOnly && (
              <button onClick={addItem} className="flex items-center gap-1 text-xs text-[--color-primary] hover:underline">
                <Plus className="h-3 w-3" /> Add item
              </button>
              )}
            </div>
            {data.itemExpenses.length === 0 ? (
              <p className="text-xs text-[--color-muted] pl-1">No items yet</p>
            ) : (
              <ExpenseTable
                currencies={data.currencies}
                cards={availableCards}
                primaryCur={primaryCur}
                entries={data.itemExpenses}
                onUpdate={updateItem}
                onRemove={removeItem}
                hideCards={hideCards}
              />
            )}
          </div>

          {/* Daily expenses */}
          <div>
            <p className="text-xs font-semibold text-[--color-muted] uppercase tracking-wide mb-2">Daily</p>
            <div className="space-y-3">
              {data.dateExpenses.map((group) => (
                <div key={group.date}>
                  <div className="flex items-center justify-between mb-1">
                    <p className="text-xs font-medium">{group.date.replace(/-/g, "/")}</p>
{!readOnly && (
                    <button
                      onClick={() => addDateEntry(group.date)}
                      className="flex items-center gap-1 text-xs text-[--color-primary] hover:underline"
                    >
                      <Plus className="h-3 w-3" /> Add
                    </button>
                    )}
                  </div>
                  {group.entries.length > 0 ? (
                    <ExpenseTable
                      currencies={data.currencies}
                      cards={availableCards}
                      primaryCur={primaryCur}
                      entries={group.entries}
                      onUpdate={(id, e) => updateDateEntry(group.date, id, e)}
                      onRemove={(id) => removeDateEntry(group.date, id)}
                      hideCards={hideCards}
                    />
                  ) : (
                    <p className="text-xs text-[--color-muted] pl-1">—</p>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Totals */}
          {allEntries.length > 0 && (
            <div className="rounded-lg border border-[--color-border] bg-[--color-surface] px-3.5 py-2.5 space-y-1">
              <p className="text-[10px] font-semibold text-[--color-muted] uppercase tracking-wide mb-1">Summary</p>
              {data.currencies.map((c) => (
                <div key={c} className="flex justify-between text-sm">
                  <span className="text-[--color-muted]">Total {c}</span>
                  <span className="font-medium">{(totalsByCur[c] ?? 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                </div>
              ))}
              {totalCashback > 0 && (
                <div className="flex justify-between text-sm">
                  <span className="text-[--color-muted]">Cashback</span>
                  <span className="font-medium text-emerald-500">−{totalCashback.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                </div>
              )}
              {netTotal !== null && primaryCur && (
                <div className="flex justify-between text-sm border-t border-[--color-border] pt-1 mt-1">
                  <span className="font-semibold">Net ({primaryCur})</span>
                  <span className="font-bold">{netTotal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                </div>
              )}
            </div>
          )}
        </>
      )}

      {/* Save */}
      {!readOnly && (
        <div className="flex justify-end pt-1">
          <Button size="sm" onClick={save} disabled={saving}>
            {saving ? "Saving…" : "Save expenses"}
          </Button>
        </div>
      )}
    </fieldset>
  );
}

// ── Travel analysis ────────────────────────────────────────────────────────────

function computeAnalysis(records: TravelRecord[]) {
  if (records.length === 0) return null;

  const totalDays = records.reduce((sum, r) => sum + tripDays(r), 0);

  const countryCounts: Record<string, number> = {};
  const cityCounts:    Record<string, number> = {};
  const transportCounts: Partial<Record<TransportType, number>> = {};

  for (const r of records) {
    const intermediate = r.stops.slice(1, -1);
    // deduplicate cities/countries within a trip so revisiting the same city counts once per trip
    for (const city    of new Set(intermediate.map(s => s.city)))    cityCounts[city]       = (cityCounts[city]       ?? 0) + 1;
    for (const country of new Set(intermediate.map(s => s.country))) countryCounts[country] = (countryCounts[country] ?? 0) + 1;
    // transport counts every leg (not deduplicated)
    for (const s of intermediate) {
      if (s.transport) transportCounts[s.transport] = (transportCounts[s.transport] ?? 0) + 1;
    }
  }

  const countries = Object.keys(countryCounts).sort();
  const topCountry = Object.entries(countryCounts).sort((a, b) => b[1] - a[1])[0];
  const topCity    = Object.entries(cityCounts).sort((a, b) => b[1] - a[1])[0];

  const sorted = [...records].sort((a, b) => tripDays(b) - tripDays(a));
  const longestTrip  = sorted[0]!;
  const shortestTrip = sorted[sorted.length - 1]!;

  const years = [...new Set(records.map((r) => r.startDate.slice(0, 4)))].sort().reverse();

  return {
    totalTrips:    records.length,
    totalDays,
    totalCountries: countries.length,
    totalCities:    Object.keys(cityCounts).length,
    countries,
    topCountry,
    topCity,
    transportCounts,
    longestTrip,
    shortestTrip,
    years,
  };
}

function AnalysisModal({ records, onClose }: { records: TravelRecord[]; onClose: () => void }) {
  const stats = computeAnalysis(records);

  return (
    <Modal title="Travel Analysis" onClose={onClose}>
      {!stats ? (
        <p className="text-sm text-[--color-muted] text-center py-8">No trips to analyse yet.</p>
      ) : (
        <div className="flex flex-col gap-5">

          {/* Summary numbers */}
          <div className="grid grid-cols-2 gap-3">
            {[
              { label: "Trips",     value: stats.totalTrips },
              { label: "Days",      value: stats.totalDays },
              { label: "Countries", value: stats.totalCountries },
              { label: "Cities",    value: stats.totalCities },
            ].map(({ label, value }) => (
              <div
                key={label}
                className="rounded-lg border border-[--color-border] bg-[--color-surface] p-4 text-center"
              >
                <p className="text-2xl font-bold">{value}</p>
                <p className="text-xs text-[--color-muted] mt-0.5">{label}</p>
              </div>
            ))}
          </div>

          {/* Highlights */}
          <div className="rounded-lg border border-[--color-border] bg-[--color-surface] p-4 space-y-2.5">
            <p className="text-xs font-semibold text-[--color-muted] uppercase tracking-wide">Highlights</p>
            {stats.topCountry && (
              <div className="flex justify-between text-sm">
                <span className="text-[--color-muted]">Most visited country</span>
                <span className="font-medium">{stats.topCountry[0]} <span className="text-[--color-muted] text-xs">({stats.topCountry[1]}x)</span></span>
              </div>
            )}
            {stats.topCity && (
              <div className="flex justify-between text-sm">
                <span className="text-[--color-muted]">Most visited city</span>
                <span className="font-medium">{stats.topCity[0]} <span className="text-[--color-muted] text-xs">({stats.topCity[1]}x)</span></span>
              </div>
            )}
            <div className="flex justify-between text-sm">
              <span className="text-[--color-muted]">Longest trip</span>
              <span className="font-medium">{stats.longestTrip.title} <span className="text-[--color-muted] text-xs">({tripDays(stats.longestTrip)}d)</span></span>
            </div>
            {stats.longestTrip.id !== stats.shortestTrip.id && (
              <div className="flex justify-between text-sm">
                <span className="text-[--color-muted]">Shortest trip</span>
                <span className="font-medium">{stats.shortestTrip.title} <span className="text-[--color-muted] text-xs">({tripDays(stats.shortestTrip)}d)</span></span>
              </div>
            )}
            <div className="flex justify-between text-sm">
              <span className="text-[--color-muted]">Active years</span>
              <span className="font-medium">{stats.years.join(", ")}</span>
            </div>
          </div>

          {/* Transport breakdown */}
          {Object.keys(stats.transportCounts).length > 0 && (
            <div className="rounded-lg border border-[--color-border] bg-[--color-surface] p-4 space-y-2.5">
              <p className="text-xs font-semibold text-[--color-muted] uppercase tracking-wide">Transport Breakdown</p>
              {(Object.entries(stats.transportCounts) as [TransportType, number][])
                .sort((a, b) => b[1] - a[1])
                .map(([type, count]) => {
                  const total = Object.values(stats.transportCounts).reduce((s, n) => s + (n ?? 0), 0);
                  const pct   = Math.round((count / total) * 100);
                  return (
                    <div key={type}>
                      <div className="flex justify-between text-sm mb-1">
                        <span>{TRANSPORT_EMOJI[type]} {TRANSPORT_LABELS[type]}</span>
                        <span className="text-[--color-muted] text-xs">{count} leg{count !== 1 ? "s" : ""} · {pct}%</span>
                      </div>
                      <div className="h-1.5 w-full rounded-full bg-[--color-border]">
                        <div
                          className="h-1.5 rounded-full bg-[--color-primary]"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
            </div>
          )}

          {/* Countries list */}
          <div className="rounded-lg border border-[--color-border] bg-[--color-surface] p-4">
            <p className="text-xs font-semibold text-[--color-muted] uppercase tracking-wide mb-2">Countries Visited</p>
            <div className="flex flex-wrap gap-1.5">
              {stats.countries.map((c) => (
                <span
                  key={c}
                  className="inline-flex items-center rounded-full border border-[--color-border] px-2.5 py-0.5 text-xs"
                >
                  {c}
                </span>
              ))}
            </div>
          </div>

        </div>
      )}
    </Modal>
  );
}

// ── Detail panel ───────────────────────────────────────────────────────────────

type DetailTab = "detail" | "expense" | "transport" | "files" | "memory";

const PANEL_MIN = 360;
const PANEL_MAX = 900;
const PANEL_DEFAULT = PANEL_MAX;

const DETAIL_TABS: { id: DetailTab; icon: string; label: string }[] = [
  { id: "detail",    icon: "📋", label: "Detail" },
  { id: "expense",   icon: "💰", label: "Expense" },
  { id: "transport", icon: "🚆", label: "Transport" },
  { id: "files",     icon: "📎", label: "Files" },
  { id: "memory",    icon: "📸", label: "Memory" },
];

function EmptyTab({ icon, text }: { icon: string; text: string }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 py-12 text-center">
      <span className="text-3xl opacity-40">{icon}</span>
      <p className="text-sm text-[--color-muted]">{text}</p>
    </div>
  );
}

function TravelDetailPanel({
  record, color, onClose, onUpdate, expensesCache, onExpensesLoaded,
}: {
  record: TravelRecord; color: string; onClose: () => void; onUpdate: () => void;
  expensesCache: Record<string, unknown[]>;
  onExpensesLoaded: (id: string, expenses: unknown[]) => void;
}) {
  const [mounted, setMounted] = useState(false);
  const [tab, setTab] = useState<DetailTab>("detail");
  const [width, setWidth] = useState(PANEL_DEFAULT);
  const [togglingChat, setTogglingChat] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const dragRef = useRef<{ startX: number; startW: number } | null>(null);

  // Owner sees everything; a grantee sees basic info (Detail + Transport) plus the sections
  // the owner switched on, and can only change things with WRITE permission.
  const access   = record.shared;
  const isOwner  = !access;
  const readOnly = !!access && access.permission === "READ";
  const tabs = DETAIL_TABS.filter((t) =>
    isOwner
    || t.id === "detail" || t.id === "transport"
    || (t.id === "expense" && access.expense)
    || (t.id === "files"   && access.files)
    || (t.id === "memory"  && access.memories));

  async function handleToggleAllowChat() {
    if (togglingChat) return;
    setTogglingChat(true);
    try {
      await apiUpdate(record.id, { allowChat: !record.allowChat });
      onUpdate();
    } finally {
      setTogglingChat(false);
    }
  }

  useEffect(() => { setMounted(true); }, []);
  useEffect(() => { setTab("detail"); }, [record.id]);

  const tripFlights = useTripFlights(record, tab === "transport");

  const onResizeStart = useCallback((e: React.MouseEvent | React.TouchEvent) => {
    const clientX = "touches" in e ? e.touches[0]!.clientX : e.clientX;
    dragRef.current = { startX: clientX, startW: width };

    const onMove = (ev: MouseEvent | TouchEvent) => {
      if (!dragRef.current) return;
      const x = "touches" in ev ? (ev as TouchEvent).touches[0]!.clientX : (ev as MouseEvent).clientX;
      const next = Math.min(PANEL_MAX, Math.max(PANEL_MIN, dragRef.current.startW - (x - dragRef.current.startX)));
      setWidth(next);
    };
    const onUp = () => {
      dragRef.current = null;
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("touchmove", onMove);
      window.removeEventListener("mouseup",   onUp);
      window.removeEventListener("touchend",  onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("touchmove", onMove);
    window.addEventListener("mouseup",   onUp);
    window.addEventListener("touchend",  onUp);
  }, [width]);

  if (!mounted) return null;

  const days       = tripDays(record);
  const year       = record.startDate.slice(0, 4);
  const route      = record.stops.map((s) => s.city).join(" → ");
  const countries  = new Set(record.stops.map((s) => s.country)).size;
  const cities     = new Set(record.stops.map((s) => s.city)).size;

  const legs = record.stops.slice(1).map((s, i) => ({
    from:         record.stops[i]!.city,
    to:           s.city,
    transport:    s.transport,
    flightNumber: s.flightNumber,
    flightDate:   s.flightDate,
    flightRemindHours: s.flightRemindHours,
    seatNumber:   s.seatNumber,
    transfers:    s.transfers ?? [],
    notes:        s.notes,
  }));

  return createPortal(
    <div className="fixed inset-0 z-[9999]">
      <div className="absolute inset-0 bg-black/20 backdrop-blur-sm" onClick={onClose} />
      <aside
        style={{ "--panel-w": `${width}px` } as React.CSSProperties}
        className="absolute right-0 top-0 flex h-full w-full flex-col border-l border-[--color-border] bg-[--color-surface-raised] shadow-xl sm:w-[var(--panel-w)]"
      >
        {/* Resize handle (desktop only) */}
        <div
          onMouseDown={onResizeStart}
          onTouchStart={onResizeStart}
          className="absolute left-0 top-0 z-10 hidden h-full w-1.5 -translate-x-1/2 cursor-col-resize select-none sm:block hover:bg-[--color-primary]/30"
          title="Drag to resize"
        />

        {/* Header */}
        <div className="flex items-start justify-between gap-2 border-b border-[--color-border] px-4 py-3">
          <div className="min-w-0">
            <p className="text-sm font-semibold truncate">{record.title}</p>
            <p className="text-xs text-[--color-muted] mt-0.5">
              {year} · {days} day{days !== 1 ? "s" : ""}{route ? ` · ${route}` : ""}
            </p>
          </div>
          <div className="flex items-center gap-0.5 shrink-0">
            <button
              onClick={() => setWidth(width === PANEL_MAX ? PANEL_DEFAULT : PANEL_MAX)}
              className="rounded-md p-1 text-[--color-muted] hover:bg-[--color-border]/50"
              title={width === PANEL_MAX ? "Restore size" : "Expand to full"}
            >
              <Maximize2 className="h-3.5 w-3.5" />
            </button>
            <button onClick={onClose} className="rounded-md p-1 text-[--color-muted] hover:bg-[--color-border]/50">
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Tabs */}
        <div className="flex items-center justify-between border-b border-[--color-border] px-2 overflow-x-auto">
          <div className="flex">
            {tabs.map((t) => (
              <button
                key={t.id}
                onClick={() => setTab(t.id)}
                className={`flex items-center gap-1.5 whitespace-nowrap border-b-2 -mb-px px-3 py-2.5 text-xs font-medium transition-colors ${
                  tab === t.id
                    ? "border-[--color-primary] text-[--color-primary]"
                    : "border-transparent text-[--color-muted] hover:text-[--color-fg]"
                }`}
              >
                <span>{t.icon}</span> {t.label}
              </button>
            ))}
          </div>
          {access ? (
            <div className="flex min-w-0 shrink items-center gap-1.5 pl-3 pr-1">
              <SharedBadge record={record} />
              {access.ownerEmail && (
                <span className="truncate text-xs text-[--color-muted]">Shared by {access.ownerEmail}</span>
              )}
            </div>
          ) : (
          <div className="flex items-center gap-1.5 shrink-0 pl-3 pr-1">
            <button
              onClick={() => setShareOpen(true)}
              className="mr-2 flex items-center gap-1 rounded-md border border-[--color-border] px-2 py-1 text-xs font-medium hover:bg-[--color-border]/50"
              title="Share this trip with other people"
            >
              <Share2 className="h-3 w-3" /> Share
            </button>
            <span className="text-xs text-[--color-muted] whitespace-nowrap">Allow Chat?</span>
            <button
              role="switch"
              aria-checked={record.allowChat}
              disabled={togglingChat}
              onClick={handleToggleAllowChat}
              title="Let the AI chat agent read this trip's data"
              className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors disabled:cursor-wait disabled:opacity-60 ${
                record.allowChat ? "bg-black dark:bg-white" : "bg-neutral-300 dark:bg-neutral-600"
              }`}
            >
              <span
                className={`inline-block h-4 w-4 transform rounded-full shadow transition-transform duration-200 ${
                  record.allowChat ? "translate-x-[18px] bg-white dark:bg-black" : "translate-x-0.5 bg-white"
                }`}
              />
            </button>
          </div>
          )}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-4 py-4">
          {tab === "detail" && (
            <div className="space-y-4">
              <p className="text-sm leading-relaxed">
                {record.notes || "No notes for this trip yet."}
              </p>
              <div className="grid grid-cols-2 gap-2.5">
                {[
                  { label: "Year",      value: year },
                  { label: "Duration",  value: `${days} day${days !== 1 ? "s" : ""}` },
                  { label: "Countries", value: countries },
                  { label: "Cities",    value: cities },
                ].map(({ label, value }) => (
                  <div key={label} className="rounded-lg border border-[--color-border] bg-[--color-surface] p-3">
                    <p className="text-[10px] uppercase tracking-wide text-[--color-muted]">{label}</p>
                    <p className="text-sm font-medium mt-0.5">{value}</p>
                  </div>
                ))}
              </div>
              {record.stops.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {record.stops.map((s, i) => (
                    <span
                      key={i}
                      className="inline-flex items-center gap-0.5 rounded-full px-2.5 py-0.5 text-xs font-medium"
                      style={{ backgroundColor: `${color}20`, color }}
                    >
                      <MapPin className="h-2.5 w-2.5" /> {s.city}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === "expense" && tabs.some((t) => t.id === "expense") && (
            <ExpenseTab
              record={record}
              onSaved={onUpdate}
              cachedExpenses={expensesCache[record.id]}
              onExpensesLoaded={onExpensesLoaded}
              readOnly={readOnly}
            />
          )}

          {tab === "transport" && (
            legs.length === 0 ? (
              <EmptyTab icon="🚆" text="Add stops to see transport legs." />
            ) : (
              <div className="space-y-2.5">
                {legs.map((leg, i) => (
                  <div key={i} className="flex items-center gap-3 rounded-lg border border-[--color-border] bg-[--color-surface] px-3.5 py-2.5">
                    <span
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-base"
                      style={{ backgroundColor: `${color}20` }}
                    >
                      {leg.transport ? TRANSPORT_EMOJI[leg.transport] : "📍"}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium truncate">
                        {leg.from}
                        {leg.transfers.map((t, ti) => (
                          <span key={ti} className="text-[--color-muted] font-normal"> → {t.city}</span>
                        ))}
                        {" "}→ {leg.to}
                      </p>
                      <p className="text-xs text-[--color-muted] mt-0.5">
                        {leg.transport ? TRANSPORT_LABELS[leg.transport] : "Mode unknown"}
                        {leg.transfers.length > 0
                          ? ` · ${leg.transfers.length} transfer${leg.transfers.length > 1 ? "s" : ""}`
                          : leg.transport ? " · Direct" : ""}
                        {leg.transfers.length === 0 && leg.flightNumber ? ` · ${leg.flightNumber}` : ""}
                        {leg.transfers.length === 0 && leg.seatNumber ? ` · Seat ${leg.seatNumber}` : ""}
                        {leg.notes ? ` · ${leg.notes}` : ""}
                      </p>
                      {leg.transfers.length > 0 && (
                        <ul className="mt-1.5 space-y-0.5 text-[11px] text-[--color-muted]">
                          {[leg.from, ...leg.transfers.map((t) => t.city)].map((segFrom, si) => {
                            const segTo   = si < leg.transfers.length ? leg.transfers[si]!.city : leg.to;
                            const flight  = si === 0 ? leg.flightNumber : leg.transfers[si - 1]!.flightNumber;
                            const seat    = si === 0 ? leg.seatNumber   : leg.transfers[si - 1]!.seatNumber;
                            return (
                              <li key={si} className="truncate">
                                <span className="text-[--color-foreground]">{segFrom} → {segTo}</span>
                                {flight ? ` · ${flight}` : ""}
                                {seat ? ` · Seat ${seat}` : ""}                              </li>
                            );
                          })}
                        </ul>
                      )}
                      {leg.transport === "PLANE" && [leg, ...leg.transfers].map((seg, si) => (
                        <FlightCard
                          key={si}
                          segment={seg}
                          trip={tripFlights}
                          canEdit={!readOnly}
                          tripEnded={record.endDate < new Date().toISOString().slice(0, 10)}
                        />
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )
          )}

          {tab === "files" && tabs.some((t) => t.id === "files") && (
            <TravelFilesTab tripId={record.id} readOnly={readOnly} />
          )}

          {tab === "memory" && tabs.some((t) => t.id === "memory") && (
            <TravelMemoryTab tripId={record.id} stops={record.stops} readOnly={readOnly} />
          )}
        </div>
      </aside>
      {shareOpen && isOwner && (
        <TripShareModal tripId={record.id} tripTitle={record.title} onClose={() => setShareOpen(false)} />
      )}
    </div>,
    document.body,
  );
}

// ── Main component ─────────────────────────────────────────────────────────────

const MAP_MIN = 160;
const MAP_MAX = 700;
const MAP_DEFAULT = 380;

export function TravelManager() {
  const [records,    setRecords]    = useState<TravelRecord[]>([]);
  const [sharedRecords, setSharedRecords] = useState<TravelRecord[]>([]);
  const [loading,    setLoading]    = useState(true);
  const [saving,     setSaving]     = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailId,   setDetailId]   = useState<string | null>(null);
  const [mapHeight,  setMapHeight]  = useState(MAP_DEFAULT);
  const [expensesCache, setExpensesCache] = useState<Record<string, unknown[]>>({});
  const dragRef = useRef<{ startY: number; startH: number } | null>(null);

  const onExpensesLoaded = useCallback((id: string, expenses: unknown[]) => {
    setExpensesCache((c) => ({ ...c, [id]: expenses }));
  }, []);

  const onDragStart = useCallback((e: React.MouseEvent | React.TouchEvent) => {
    const clientY = "touches" in e ? e.touches[0]!.clientY : e.clientY;
    dragRef.current = { startY: clientY, startH: mapHeight };

    const onMove = (ev: MouseEvent | TouchEvent) => {
      if (!dragRef.current) return;
      const y = "touches" in ev ? (ev as TouchEvent).touches[0]!.clientY : (ev as MouseEvent).clientY;
      const next = Math.min(MAP_MAX, Math.max(MAP_MIN, dragRef.current.startH + y - dragRef.current.startY));
      setMapHeight(next);
    };
    const onUp = () => {
      dragRef.current = null;
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("touchmove", onMove);
      window.removeEventListener("mouseup",   onUp);
      window.removeEventListener("touchend",  onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("touchmove", onMove);
    window.addEventListener("mouseup",   onUp);
    window.addEventListener("touchend",  onUp);
  }, [mapHeight]);

  const [modal, setModal] = useState<
    | { mode: "add" }
    | { mode: "edit"; record: TravelRecord }
    | null
  >(null);

  const [analysisOpen, setAnalysisOpen] = useState(false);

  const load = useCallback(async () => {
    const [own, shared] = await Promise.all([apiList(), apiListShared()]);
    setRecords(own);
    setSharedRecords(shared);
  }, []);

  useEffect(() => {
    setLoading(true);
    load().finally(() => setLoading(false));
  }, [load]);

  async function handleSave(draft: TripDraft) {
    setSaving(true);
    try {
      const payload = draftToPayload(draft);
      if (modal?.mode === "edit") {
        await apiUpdate(modal.record.id, payload);
      } else {
        await apiCreate(payload);
      }
      setModal(null);
      await load();
    } finally {
      setSaving(false); }
  }

  async function handleDelete(id: string) {
    if (!confirm("Delete this trip?")) return;
    await apiDelete(id);
    if (selectedId === id) setSelectedId(null);
    if (detailId === id) setDetailId(null);
    await load();
  }

  async function handleLeave(r: TravelRecord) {
    const by = r.shared?.ownerEmail ? ` (shared by ${r.shared.ownerEmail})` : "";
    if (!confirm(`Remove “${r.title}”${by} from your trips? You'll lose access until it's shared with you again.`)) return;
    await apiLeave(r.id);
    const id = r.id;
    if (selectedId === id) setSelectedId(null);
    if (detailId === id) setDetailId(null);
    await load();
  }

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center">
        <p className="text-sm text-[--color-muted]">Loading…</p>
      </div>
    );
  }

  // Own trips first, then trips shared with me — colours follow this combined order.
  const allRecords   = [...records, ...sharedRecords];
  const colorOf      = (i: number) => TRIP_COLORS[i % TRIP_COLORS.length] ?? "#6b7280";
  const detailIndex  = allRecords.findIndex((r) => r.id === detailId);
  const detailRecord = detailIndex >= 0 ? allRecords[detailIndex]! : null;

  const card = (r: TravelRecord, i: number) => (
    <TripCard
      key={r.id}
      record={r}
      color={colorOf(i)}
      selected={selectedId === r.id}
      onSelect={() => { setSelectedId(r.id); setDetailId(r.id); }}
      onEdit={() => setModal({ mode: "edit", record: r })}
      onDelete={() => (r.shared ? handleLeave(r) : handleDelete(r.id))}
    />
  );

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-[--color-border] px-4 py-3">
        <div>
          <h1 className="text-sm font-semibold">Travel</h1>
          {records.length > 0 && (
            <p className="text-xs text-[--color-muted]">
              {records.length} trip{records.length !== 1 ? "s" : ""} · {new Set(records.flatMap((r) => r.stops.slice(1, -1).map((s) => s.city))).size} cities
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
          {records.length > 0 && (
            <Button size="sm" variant="ghost" onClick={() => setAnalysisOpen(true)}>
              <BarChart2 className="h-3.5 w-3.5 mr-1" /> Analysis
            </Button>
          )}
          <Button size="sm" onClick={() => setModal({ mode: "add" })}>
            <Plus className="h-3.5 w-3.5 mr-1" /> Add Trip
          </Button>
        </div>
      </div>

      {/* Map — isolate creates a stacking context so Leaflet's z-indexes (200-600) don't bleed over the mobile sidebar */}
      <div className="relative isolate shrink-0 border-b border-[--color-border]" style={{ height: mapHeight }}>
        {allRecords.length === 0 ? (
          <div className="flex h-full items-center justify-center bg-[--color-surface]">
            <div className="text-center">
              <MapPin className="mx-auto h-10 w-10 text-[--color-muted] opacity-30" />
              <p className="mt-2 text-sm text-[--color-muted]">Add your first trip to see it on the map</p>
            </div>
          </div>
        ) : (
          <TravelMap
            records={allRecords}
            selectedId={selectedId}
            onSelectRecord={setSelectedId}
          />
        )}
        {selectedId && (
          <button
            className="absolute top-3 right-3 z-[400] rounded-full bg-white dark:bg-neutral-800 border border-[--color-border] px-2 py-0.5 text-xs shadow hover:bg-[--color-border]/50"
            onClick={() => setSelectedId(null)}
          >
            Clear
          </button>
        )}
      </div>

      {/* Drag handle */}
      <div
        onMouseDown={onDragStart}
        onTouchStart={onDragStart}
        className="group flex h-2 shrink-0 cursor-row-resize items-center justify-center bg-[--color-surface] hover:bg-[--color-border]/50 select-none"
        title="Drag to resize"
      >
        <span className="h-0.5 w-8 rounded-full bg-[--color-border] group-hover:bg-[--color-muted] transition-colors" />
      </div>

      {/* Legend */}
      {allRecords.length > 0 && <Legend />}

      {/* Cards grid */}
      <div className="flex-1 overflow-y-auto px-4 py-4">
        {allRecords.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 gap-3">
            <MapPin className="h-12 w-12 text-[--color-muted] opacity-20" />
            <p className="text-sm text-[--color-muted]">No trips yet. Add your first trip!</p>
            <Button size="sm" onClick={() => setModal({ mode: "add" })}>
              <Plus className="h-3.5 w-3.5 mr-1" /> Add Trip
            </Button>
          </div>
        ) : (
          <div className="space-y-6">
            {records.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {records.map((r, i) => card(r, i))}
              </div>
            )}
            {sharedRecords.length > 0 && (
              <section className="space-y-2">
                <h2 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-[--color-muted]">
                  <Users className="h-3.5 w-3.5" /> Shared with me
                </h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {sharedRecords.map((r, i) => card(r, records.length + i))}
                </div>
              </section>
            )}
          </div>
        )}
      </div>

      {/* Add / Edit modal */}
      {modal && (
        <Modal
          title={modal.mode === "add" ? "Add Trip" : "Edit Trip"}
          onClose={() => setModal(null)}
        >
          <TripForm
            initial={modal.mode === "edit" ? draftFromRecord(modal.record) : emptyTrip()}
            onSave={handleSave}
            onCancel={() => setModal(null)}
            saving={saving}
          />
        </Modal>
      )}

      {/* Analysis modal */}
      {analysisOpen && (
        <AnalysisModal records={records} onClose={() => setAnalysisOpen(false)} />
      )}

      {/* Detail panel */}
      {detailRecord && (
        <TravelDetailPanel
          record={detailRecord}
          color={colorOf(detailIndex)}
          onClose={() => setDetailId(null)}
          onUpdate={load}
          expensesCache={expensesCache}
          onExpensesLoaded={onExpensesLoaded}
        />
      )}
    </div>
  );
}
