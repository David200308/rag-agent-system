"use client";

import { useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import type { FlightMovement, TravelRecord, TripFlight } from "@/types/travel";

export function normalizeFlightNumber(n: string): string {
  return n.replace(/[\s-]/g, "").toUpperCase();
}

const POLL_MS = 5000;
const MAX_POLLS = 24;  // give up after two minutes

export interface TripFlights {
  flights: TripFlight[] | null;                  // null while first loading
  notes:   Record<string, string>;               // per-flight outcome of the last refresh
  refresh: (f: TripFlight) => Promise<void>;
}

/**
 * Loads a trip's flight details. Lookups run in the background on the server, so while one is
 * under way (a newly added flight or a pressed Refresh) this checks for the result every 5s.
 */
export function useTripFlights(record: TravelRecord, active: boolean): TripFlights {
  const [flights, setFlights] = useState<TripFlight[] | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  // Flights the user refreshed, with the fetch time before it, to tell whether it changed anything.
  const asked = useRef(new Map<string, string | null>());
  const poll = useRef<() => void>(() => {});
  const url = `/api/travel/${encodeURIComponent(record.id)}/flights`;

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    let polls = 0;
    const requests = asked.current;
    requests.clear();
    setFlights(null);
    setNotes({});

    const load = async () => {
      let next: TripFlight[] | null = null;
      try {
        const res = await fetch(url);
        if (res.ok) next = (await res.json()) as TripFlight[];
      } catch { /* keep what is on screen */ }
      if (cancelled) return;
      setFlights((prev) => next ?? prev ?? []);
      const gaveUp = ++polls >= MAX_POLLS;
      for (const f of next ?? []) {
        if (!requests.has(f.id) || (f.refreshing && !gaveUp)) continue;
        const unchanged = (f.fetchedAt ?? null) === requests.get(f.id);
        requests.delete(f.id);
        setNotes((n) => ({ ...n, [f.id]: unchanged ? "Couldn't get an update. Please try again later." : "Updated." }));
      }
      const waiting = next ? next.some((f) => f.refreshing) : requests.size > 0;
      // The first check may run before a just-saved flight has been picked up at all.
      if (!gaveUp && (waiting || polls === 1)) timer = setTimeout(load, POLL_MS);
    };
    poll.current = () => { clearTimeout(timer); polls = 0; timer = setTimeout(load, POLL_MS); };
    void load();
    return () => { cancelled = true; clearTimeout(timer); poll.current = () => {}; };
  }, [url, record.updatedAt, active]);

  const refresh = async (f: TripFlight) => {
    const fail = (msg: string) => setNotes((n) => ({ ...n, [f.id]: msg }));
    fail("");
    try {
      const res = await fetch(`${url}/${encodeURIComponent(f.id)}/refresh`, { method: "POST" });
      if (res.status === 409) return fail("This flight was updated in the last few minutes or can't be updated now.");
      if (!res.ok) return fail("Couldn't start the update. Please try again.");
    } catch {
      return fail("Couldn't start the update. Please try again.");
    }
    asked.current.set(f.id, f.fetchedAt ?? null);
    setFlights((list) => list?.map((x) => (x.id === f.id ? { ...x, refreshing: true } : x)) ?? list);
    poll.current();
  };

  return { flights, notes, refresh };
}

const STATUS: Record<string, { label: string; bad?: boolean }> = {
  EnRoute: { label: "En route" }, CheckIn: { label: "Check-in open" }, Boarding: { label: "Boarding" },
  GateClosed: { label: "Gate closed", bad: true }, Departed: { label: "Departed" },
  Delayed: { label: "Delayed", bad: true }, Approaching: { label: "Landing soon" }, Arrived: { label: "Arrived" },
  Canceled: { label: "Cancelled", bad: true }, Diverted: { label: "Diverted", bad: true },
  CanceledUncertain: { label: "May be cancelled", bad: true }, Expected: { label: "On schedule" },
};

// Shown exactly as local airport time: read the text rather than converting to the viewer's zone.
function localTime(iso?: string | null) { return iso ? iso.slice(11, 16) : null; }

function Endpoint({ label, m }: { label: string; m: FlightMovement }) {
  const scheduled = localTime(m.scheduled);
  const time = localTime(m.estimated) ?? scheduled;
  const day = (m.estimated ?? m.scheduled)?.slice(5, 10);
  const facts = [
    m.terminal && `Terminal ${m.terminal}`, m.gate && `Gate ${m.gate}`,
    m.checkInDesk && `Check-in ${m.checkInDesk}`, m.baggageBelt && `Belt ${m.baggageBelt}`,
  ].filter(Boolean);
  return (
    <div className="min-w-0 flex-1">
      <p className="text-[10px] uppercase tracking-wide text-[--color-muted]">{label}</p>
      <p className="text-sm font-semibold">
        {m.iata ?? m.city ?? "—"}{time ? ` · ${time}` : ""}
        {day && <span className="ml-1 text-[11px] font-normal text-[--color-muted]">{day}</span>}
      </p>
      {scheduled && time !== scheduled && (
        <p className="text-[11px] text-amber-600">Scheduled {scheduled}</p>
      )}
      {m.airport && <p className="truncate text-[11px] text-[--color-muted]" title={m.airport}>{m.airport}</p>}
      {facts.length > 0 && <p className="text-[11px] font-medium">{facts.join(" · ")}</p>}
    </div>
  );
}

export interface FlightSegmentInfo {
  flightNumber?: string | null;
  flightDate?:   string | null;
  flightRemindHours?: number | null;
}

function RefreshButton({ flight, note, onRefresh }: {
  flight: TripFlight; note?: string; onRefresh: (f: TripFlight) => Promise<void>;
}) {
  const [sending, setSending] = useState(false);
  const busy = sending || flight.refreshing;
  return (
    <div className="flex items-center gap-2">
      <button
        type="button"
        disabled={busy}
        onClick={async () => { setSending(true); try { await onRefresh(flight); } finally { setSending(false); } }}
        className="flex shrink-0 items-center gap-1 rounded-md border border-[--color-border] px-2 py-1 text-[11px] hover:bg-[--color-border]/50 disabled:opacity-60"
      >
        <RefreshCw className={`h-3 w-3 ${busy ? "animate-spin" : ""}`} />
        {busy ? "Updating…" : "Refresh"}
      </button>
      <span role="status" className="text-[11px] text-[--color-muted]">
        {busy ? "Getting the latest details in the background." : note}
      </span>
    </div>
  );
}

export function FlightCard({ segment, trip, canEdit, tripEnded }: {
  segment: FlightSegmentInfo; trip: TripFlights; canEdit: boolean; tripEnded: boolean;
}) {
  const { flights, notes, refresh } = trip;
  if (!segment.flightNumber || flights === null) return null;
  const number = normalizeFlightNumber(segment.flightNumber);
  const f = flights.find((x) => x.flightNumber === number
    && (segment.flightDate ? x.flightDate === segment.flightDate : x.dateAssumed));
  const note = "mt-1.5 text-[11px] text-[--color-muted]";

  if (!f) {
    if (tripEnded || segment.flightDate) return null;
    return canEdit
      ? <p className={note}>{number}: edit the trip and add a flight date to see terminal, gate and times.</p>
      : null;
  }

  const d = f.details;
  const assumed = f.dateAssumed
    && <p className={note}>Assuming {f.flightDate} from your trip dates.{canEdit ? " Edit the trip to set the flight date." : ""}</p>;
  if (!d) {
    const past = f.flightDate < new Date().toISOString().slice(0, 10);
    if (past) return null;
    const refreshButton = canEdit && f.lookupEnabled && <RefreshButton flight={f} note={notes[f.id]} onRefresh={refresh} />;
    return (
      <>
        <p className={note}>
          {number}: {!f.lookupEnabled ? "flight lookup isn't set up yet."
            : f.status === "NOT_FOUND" ? "no flight found for this number and date."
            : f.refreshing ? "looking up flight details…"
            : "no current flight details. Press Refresh to get them."}
          {segment.flightRemindHours ? " The reminder needs a departure time to be sent." : ""}
        </p>
        {assumed}
        {refreshButton && <div className="mt-1.5">{refreshButton}</div>}
      </>
    );
  }

  const st = d.status ? STATUS[d.status] : undefined;
  const summary = [
    d.airline && (d.codeshare === "IsCodeshared" ? `${d.airline} (codeshare, flown by a partner)` : d.airline),
    d.aircraftModel,
    d.durationMinutes && `${Math.floor(d.durationMinutes / 60)}h ${d.durationMinutes % 60}m`,
    d.distanceKm && `${d.distanceKm.toLocaleString()} km`,
  ].filter(Boolean);

  return (
    <div className="mt-2 space-y-2 rounded-md border border-[--color-border] p-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold">{number} · {f.flightDate}</span>
        {st && <span className={`text-[11px] font-medium ${st.bad ? "text-red-500" : "text-emerald-600"}`}>{st.label}</span>}
      </div>
      <div className="flex gap-3">
        <Endpoint label="Departs" m={d.departure} />
        <Endpoint label="Arrives" m={d.arrival} />
      </div>
      {summary.length > 0 && <p className="text-[11px] text-[--color-muted]">{summary.join(" · ")}</p>}
      {!!segment.flightRemindHours && (
        <p className="text-[11px] text-[--color-muted]">🔔 Reminder {segment.flightRemindHours}h before departure</p>
      )}
      {assumed}
      {canEdit && f.lookupEnabled && f.flightDate >= new Date().toISOString().slice(0, 10) && (
        <RefreshButton flight={f} note={notes[f.id]} onRefresh={refresh} />
      )}
      <p className="text-[10px] text-[--color-muted]">
        {f.fetchedAt ? `Updated ${new Date(f.fetchedAt).toLocaleString()} · ` : ""}
        Data by <a className="underline" href="https://aerodatabox.com" target="_blank" rel="noreferrer">AeroDataBox</a>
      </p>
    </div>
  );
}
