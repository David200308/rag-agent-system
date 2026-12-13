"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ChevronLeft, ChevronRight, Download, ImagePlus, MapPin, Search, Trash2, X,
} from "lucide-react";
import {
  PHOTO_ACCEPT, extOf, makeRenditions, pairLivePhotos, type UploadItem,
} from "@/lib/photoProcessing";

// ── Types & API ────────────────────────────────────────────────────────────────

interface Memory {
  id: string;
  tripId: string;
  filename: string;
  format: "jpeg" | "png" | "heic" | "raw";
  sizeBytes: number;
  hasThumb: boolean;
  hasPreview: boolean;
  live: boolean;
  videoSize: number | null;
  width: number | null;
  height: number | null;
  caption: string | null;
  location: string | null;
  takenDate: string | null;   // YYYY-MM-DD — only ever user-entered
  takenTime: string | null;   // HH:mm
  createdAt: string;
}

const base = (tripId: string) => `/api/travel/${encodeURIComponent(tripId)}/memories`;
const one = (tripId: string, id: string) => `${base(tripId)}/${encodeURIComponent(id)}`;
const assetUrl = (tripId: string, id: string, asset: "thumb" | "preview" | "video" | "original") =>
  `${one(tripId, id)}/${asset}`;

async function errorText(res: Response): Promise<string> {
  try {
    const j = (await res.json()) as { error?: string };
    if (j.error) return j.error;
  } catch { /* not JSON */ }
  return res.status === 413 ? "File exceeds 8 MB limit" : `Request failed (${res.status})`;
}

function formatSize(n: number) {
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function formatTaken(m: Memory) {
  if (!m.takenDate) return null;
  const d = new Date(`${m.takenDate}T00:00:00`);
  const date = d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  return m.takenTime ? `${date} · ${m.takenTime}` : date;
}

/** Dated photos in chronological order first, then undated ones in upload order. */
function compareMemories(a: Memory, b: Memory) {
  if (a.takenDate && b.takenDate) {
    const ka = `${a.takenDate}T${a.takenTime ?? "99:99"}`;
    const kb = `${b.takenDate}T${b.takenTime ?? "99:99"}`;
    if (ka !== kb) return ka < kb ? -1 : 1;
  } else if (a.takenDate !== b.takenDate) {
    return a.takenDate ? -1 : 1;
  }
  return a.createdAt.localeCompare(b.createdAt);
}

const FORMAT_LABEL: Record<Memory["format"], string> = { jpeg: "JPEG", png: "PNG", heic: "HEIC", raw: "RAW" };

const inputCls =
  "w-full rounded-md border border-white/15 bg-white/5 px-2.5 py-1.5 text-sm text-white outline-none " +
  "placeholder:text-white/35 focus:border-white/40";

function LiveBadge({ active = false }: { active?: boolean }) {
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-semibold tracking-wide ${
      active ? "bg-white text-black" : "bg-black/45 text-white backdrop-blur-sm"
    }`}>
      <span className="relative inline-block h-2.5 w-2.5 rounded-full border border-current">
        <span className="absolute inset-[2px] rounded-full bg-current" />
      </span>
      LIVE
    </span>
  );
}

// ── Viewer (lightbox) ──────────────────────────────────────────────────────────

function Viewer({ tripId, list, index, setIndex, onClose, onChanged, onDeleted, locationSuggestions, suggestionsId, readOnly }: {
  tripId: string;
  readOnly: boolean;
  list: Memory[];
  index: number;
  setIndex: (i: number) => void;
  onClose: () => void;
  onChanged: (m: Memory) => void;
  onDeleted: (id: string) => void;
  locationSuggestions: string[];
  suggestionsId: string;
}) {
  const m = list[index]!;
  const [caption, setCaption]   = useState(m.caption ?? "");
  const [location, setLocation] = useState(m.location ?? "");
  const [date, setDate]         = useState(m.takenDate ?? "");
  const [time, setTime]         = useState(m.takenTime ?? "");
  const [saving, setSaving]     = useState(false);
  const [busy, setBusy]         = useState(false);
  const [error, setError]       = useState<string | null>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [playing, setPlaying]   = useState(false);
  const videoCache = useRef(new Map<string, string>());
  const movInput = useRef<HTMLInputElement>(null);

  // Reset the form whenever we move to another photo.
  useEffect(() => {
    setCaption(m.caption ?? "");
    setLocation(m.location ?? "");
    setDate(m.takenDate ?? "");
    setTime(m.takenTime ?? "");
    setError(null);
    setPlaying(false);
    setVideoUrl(videoCache.current.get(m.id) ?? null);
  }, [m.id, m.caption, m.location, m.takenDate, m.takenTime]);

  useEffect(() => {
    const cache = videoCache.current;
    return () => { for (const u of cache.values()) URL.revokeObjectURL(u); };
  }, []);

  const dirty = caption !== (m.caption ?? "") || location !== (m.location ?? "")
             || date !== (m.takenDate ?? "") || time !== (m.takenTime ?? "");

  const prev = useCallback(() => { if (index > 0) setIndex(index - 1); }, [index, setIndex]);
  const next = useCallback(() => { if (index < list.length - 1) setIndex(index + 1); }, [index, list.length, setIndex]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && /^(INPUT|TEXTAREA)$/.test(e.target.tagName);
      if (e.key === "Escape") { e.stopPropagation(); onClose(); }
      else if (!typing && e.key === "ArrowLeft") prev();
      else if (!typing && e.key === "ArrowRight") next();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose, prev, next]);

  async function playLive() {
    if (!m.live) return;
    let url = videoCache.current.get(m.id);
    if (!url) {
      const res = await fetch(assetUrl(tripId, m.id, "video"));
      if (!res.ok) { setError("Could not load the Live Photo video"); return; }
      url = URL.createObjectURL(await res.blob());
      videoCache.current.set(m.id, url);
    }
    setVideoUrl(url);
    setPlaying(true);
  }

  async function save() {
    setSaving(true);
    setError(null);
    const res = await fetch(one(tripId, m.id), {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ caption, location, takenDate: date, takenTime: date ? time : "" }),
    });
    setSaving(false);
    if (!res.ok) { setError(await errorText(res)); return; }
    onChanged(await res.json() as Memory);
  }

  async function remove() {
    if (!confirm(`Delete this photo${m.live ? " and its Live video" : ""}? This cannot be undone.`)) return;
    const res = await fetch(one(tripId, m.id), { method: "DELETE" });
    if (!res.ok) { setError(await errorText(res)); return; }
    onDeleted(m.id);
  }

  async function attachVideo(file: File) {
    if (extOf(file.name) !== "mov") { setError("Live Photo video must be a .mov file"); return; }
    if (file.size > 8 * 1024 * 1024) { setError("Live Photo video exceeds 8 MB"); return; }
    setBusy(true);
    const form = new FormData();
    form.append("file", file, file.name);
    const res = await fetch(assetUrl(tripId, m.id, "video"), { method: "PUT", body: form });
    setBusy(false);
    if (movInput.current) movInput.current.value = "";
    if (!res.ok) { setError(await errorText(res)); return; }
    const cached = videoCache.current.get(m.id);
    if (cached) { URL.revokeObjectURL(cached); videoCache.current.delete(m.id); }
    onChanged(await res.json() as Memory);
  }

  async function removeVideo() {
    if (!confirm("Remove the Live video? The still photo is kept.")) return;
    setBusy(true);
    const res = await fetch(assetUrl(tripId, m.id, "video"), { method: "DELETE" });
    setBusy(false);
    if (!res.ok) { setError(await errorText(res)); return; }
    onChanged(await res.json() as Memory);
  }

  let stage: React.ReactNode;
  if (m.hasPreview || m.hasThumb) {
    stage = (
      // eslint-disable-next-line @next/next/no-img-element -- private, cookie-authenticated photo; next/image would fetch it server-side without the session and keep it in a shared cache
      <img
        key={m.id}
        src={assetUrl(tripId, m.id, m.hasPreview ? "preview" : "thumb")}
        alt={m.caption ?? m.filename}
        className={`max-h-full max-w-full object-contain transition-opacity ${playing ? "opacity-0" : "opacity-100"}`}
      />
    );
  } else {
    stage = (
      <div className="flex flex-col items-center gap-2 text-center text-white/70">
        <span className="rounded-md border border-white/25 px-2 py-1 text-xs font-semibold">{FORMAT_LABEL[m.format]}</span>
        <p className="max-w-xs text-sm">Your browser couldn&apos;t make a preview of this file. Download the original to view it.</p>
      </div>
    );
  }

  return createPortal(
    <div className="fixed inset-0 z-[10000] flex flex-col bg-black/95 text-white md:flex-row" onClick={onClose}>
      <div className="flex min-w-0 flex-1 flex-col" onClick={(e) => e.stopPropagation()}>
        {/* top bar */}
        <div className="flex items-center justify-between gap-3 px-4 py-3">
          <div className="flex min-w-0 items-center gap-2 text-sm">
            <span className="text-white/50">{index + 1} / {list.length}</span>
            {m.live && (
              <button onMouseEnter={() => void playLive()} onClick={() => void playLive()} title="Play Live Photo">
                <LiveBadge active={playing} />
              </button>
            )}
          </div>
          <button onClick={onClose} className="rounded-md p-1.5 text-white/70 hover:bg-white/10" title="Close (Esc)">
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* stage */}
        <div className="relative flex min-h-0 flex-1 items-center justify-center px-14 pb-6">
          {stage}
          {playing && videoUrl && (
            <video
              src={videoUrl}
              autoPlay
              playsInline
              onEnded={() => setPlaying(false)}
              className="absolute inset-0 m-auto max-h-full max-w-full object-contain"
            />
          )}
          <button onClick={prev} disabled={index === 0}
                  className="absolute left-3 top-1/2 -translate-y-1/2 rounded-full bg-white/10 p-2 hover:bg-white/20 disabled:opacity-20">
            <ChevronLeft className="h-5 w-5" />
          </button>
          <button onClick={next} disabled={index === list.length - 1}
                  className="absolute right-3 top-1/2 -translate-y-1/2 rounded-full bg-white/10 p-2 hover:bg-white/20 disabled:opacity-20">
            <ChevronRight className="h-5 w-5" />
          </button>
        </div>
      </div>

      {/* details panel */}
      <aside className="flex max-h-[45vh] w-full shrink-0 flex-col gap-4 overflow-y-auto border-t border-white/10 bg-white/[0.03] p-4 md:max-h-none md:w-80 md:border-l md:border-t-0"
             onClick={(e) => e.stopPropagation()}>
        <datalist id={suggestionsId}>
          {locationSuggestions.map((l) => <option key={l} value={l} />)}
        </datalist>
        {readOnly ? (
          <div className="space-y-2.5 text-sm">
            {m.caption && <p className="whitespace-pre-line">{m.caption}</p>}
            {m.location && (
              <p className="flex items-center gap-1.5 text-white/75"><MapPin className="h-3.5 w-3.5" /> {m.location}</p>
            )}
            {formatTaken(m) && <p className="text-white/60">{formatTaken(m)}</p>}
            {!m.caption && !m.location && !formatTaken(m) && <p className="text-white/45">No details added.</p>}
          </div>
        ) : (
        <div className="space-y-3">
          <label className="block space-y-1">
            <span className="text-[11px] uppercase tracking-wide text-white/45">Caption</span>
            <textarea value={caption} onChange={(e) => setCaption(e.target.value)} rows={3} maxLength={2000}
                      placeholder="Add a caption…" className={`${inputCls} resize-none`} />
          </label>
          <label className="block space-y-1">
            <span className="text-[11px] uppercase tracking-wide text-white/45">Location</span>
            <input value={location} onChange={(e) => setLocation(e.target.value)} list={suggestionsId}
                   maxLength={200} placeholder="e.g. Colosseum, Rome" className={inputCls} />
          </label>
          <div className="grid grid-cols-[1fr_auto] gap-2">
            <label className="block space-y-1">
              <span className="text-[11px] uppercase tracking-wide text-white/45">Date</span>
              <input type="date" value={date} onChange={(e) => setDate(e.target.value)}
                     className={`${inputCls} [color-scheme:dark]`} />
            </label>
            <label className="block space-y-1">
              <span className="text-[11px] uppercase tracking-wide text-white/45">Time</span>
              <input type="time" value={time} onChange={(e) => setTime(e.target.value)} disabled={!date}
                     className={`${inputCls} w-28 [color-scheme:dark] disabled:opacity-40`} />
            </label>
          </div>
          <p className="text-[11px] text-white/40">Optional. Leave the date empty if you don&apos;t want one.</p>
          <button onClick={() => void save()} disabled={!dirty || saving}
                  className="w-full rounded-md bg-white px-3 py-1.5 text-sm font-medium text-black disabled:opacity-30">
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
        )}

        {error && <p className="rounded-md bg-red-500/15 px-2.5 py-1.5 text-xs text-red-300">{error}</p>}

        <dl className="space-y-1.5 border-t border-white/10 pt-3 text-xs">
          <div className="flex justify-between gap-2"><dt className="text-white/45">File</dt><dd className="truncate" title={m.filename}>{m.filename}</dd></div>
          <div className="flex justify-between gap-2"><dt className="text-white/45">Format</dt><dd>{FORMAT_LABEL[m.format]}{m.live ? " · Live" : ""}</dd></div>
          <div className="flex justify-between gap-2"><dt className="text-white/45">Size</dt><dd>{formatSize(m.sizeBytes)}{m.videoSize ? ` + ${formatSize(m.videoSize)} video` : ""}</dd></div>
          {m.width && m.height && (
            <div className="flex justify-between gap-2"><dt className="text-white/45">Dimensions</dt><dd>{m.width} × {m.height}</dd></div>
          )}
          <div className="flex justify-between gap-2"><dt className="text-white/45">Uploaded</dt><dd>{new Date(m.createdAt).toLocaleDateString()}</dd></div>
        </dl>

        <div className="mt-auto space-y-1.5 border-t border-white/10 pt-3">
          <a href={assetUrl(tripId, m.id, "original")} download={m.filename}
             className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-white/10">
            <Download className="h-4 w-4" /> Download original
          </a>
          {!readOnly && (<>
          <button onClick={() => movInput.current?.click()} disabled={busy}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-white/10 disabled:opacity-40">
            <LiveBadge /> {m.live ? "Replace Live video (.mov)" : "Add Live video (.mov)"}
          </button>
          {m.live && (
            <button onClick={() => void removeVideo()} disabled={busy}
                    className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm text-white/70 hover:bg-white/10 disabled:opacity-40">
              <X className="h-4 w-4" /> Remove Live video
            </button>
          )}
          <button onClick={() => void remove()}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm text-red-300 hover:bg-red-500/15">
            <Trash2 className="h-4 w-4" /> Delete photo
          </button>
          <input ref={movInput} type="file" accept="video/quicktime,.mov" className="hidden"
                 onChange={(e) => { const f = e.target.files?.[0]; if (f) void attachVideo(f); }} />
          </>)}
        </div>
      </aside>
    </div>,
    document.body,
  );
}

// ── Main tab ───────────────────────────────────────────────────────────────────

export function TravelMemoryTab({ tripId, stops, readOnly = false }: {
  tripId: string;
  stops: { city: string; country: string }[];
  readOnly?: boolean;
}) {
  const [memories, setMemories] = useState<Memory[]>([]);
  const [loading, setLoading]   = useState(true);
  const [error, setError]       = useState<string | null>(null);
  const [query, setQuery]       = useState("");
  const [batchLocation, setBatchLocation] = useState("");
  const [batchDate, setBatchDate]         = useState("");
  const [progress, setProgress] = useState<{ done: number; total: number; name: string } | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [viewerId, setViewerId] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const suggestionsId = `travel-memory-locations-${tripId}`;

  const refresh = useCallback(async () => {
    const res = await fetch(base(tripId));
    if (res.ok) setMemories(await res.json() as Memory[]);
    else setError(await errorText(res));
    setLoading(false);
  }, [tripId]);

  useEffect(() => { void refresh(); }, [refresh]);

  const locationSuggestions = useMemo(() => {
    const s = new Set<string>();
    for (const st of stops) if (st.city) s.add(st.country ? `${st.city}, ${st.country}` : st.city);
    for (const m of memories) if (m.location) s.add(m.location);
    return [...s];
  }, [stops, memories]);

  const sorted = useMemo(() => [...memories].sort(compareMemories), [memories]);
  const q = query.trim().toLowerCase();
  const visible = useMemo(
    () => q
      ? sorted.filter((m) => [m.caption, m.location, m.filename].some((v) => v?.toLowerCase().includes(q)))
      : sorted,
    [sorted, q],
  );
  const viewerIndex = viewerId ? visible.findIndex((m) => m.id === viewerId) : -1;

  async function uploadOne(item: UploadItem): Promise<string | null> {
    const r = await makeRenditions(item.photo);
    const form = new FormData();
    form.append("original", item.photo, item.photo.name);
    if (r.thumb) form.append("thumb", r.thumb, "thumb.jpg");
    if (r.width) form.append("width", String(r.width));
    if (r.height) form.append("height", String(r.height));
    if (batchLocation.trim()) form.append("location", batchLocation.trim());
    if (batchDate) form.append("takenDate", batchDate);

    const res = await fetch(base(tripId), { method: "POST", body: form });
    if (!res.ok) return `${item.photo.name}: ${await errorText(res)}`;
    const created = await res.json() as Memory;

    // Preview and Live video go up separately so no request exceeds the proxy's 10 MB body limit.
    const problems: string[] = [];
    if (r.preview) {
      const pf = new FormData();
      pf.append("file", r.preview, "preview.jpg");
      const pr = await fetch(assetUrl(tripId, created.id, "preview"), { method: "PUT", body: pf });
      if (!pr.ok) problems.push(`preview: ${await errorText(pr)}`);
    }
    if (item.video) {
      const vf = new FormData();
      vf.append("file", item.video, item.video.name);
      const vr = await fetch(assetUrl(tripId, created.id, "video"), { method: "PUT", body: vf });
      if (!vr.ok) problems.push(`Live video: ${await errorText(vr)}`);
    }
    return problems.length ? `${item.photo.name}: uploaded, but ${problems.join("; ")}` : null;
  }

  async function upload(list: FileList | File[]) {
    setError(null);
    const { items, problems } = pairLivePhotos(Array.from(list));
    for (let i = 0; i < items.length; i++) {
      setProgress({ done: i, total: items.length, name: items[i]!.photo.name });
      try {
        const p = await uploadOne(items[i]!);
        if (p) problems.push(p);
      } catch {
        problems.push(`${items[i]!.photo.name}: upload failed`);
      }
    }
    setProgress(null);
    if (items.length) await refresh();
    if (problems.length) setError(problems.join("\n"));
    if (inputRef.current) inputRef.current.value = "";
  }

  const uploading = progress !== null;

  let content: React.ReactNode;
  if (loading) {
    content = <p className="py-8 text-center text-sm text-[--color-muted]">Loading…</p>;
  } else if (memories.length === 0) {
    content = (
      <div className="flex flex-col items-center gap-2 py-12 text-center">
        <span className="text-3xl opacity-40">📸</span>
        <p className="text-sm text-[--color-muted]">
          {readOnly ? "No photos have been added to this trip yet." : "No photos yet. Add the moments from this trip."}
        </p>
      </div>
    );
  } else if (visible.length === 0) {
    content = <p className="py-8 text-center text-sm text-[--color-muted]">No photos match “{query.trim()}”.</p>;
  } else {
    content = (
      <div className="grid grid-cols-3 gap-1 sm:grid-cols-4 lg:grid-cols-5">
        {visible.map((m) => {
          const taken = formatTaken(m);
          return (
            <button key={m.id} onClick={() => setViewerId(m.id)}
                    className="group relative aspect-square overflow-hidden rounded-sm bg-[--color-border]/40">
              {m.hasThumb ? (
                // eslint-disable-next-line @next/next/no-img-element -- see note in Viewer: private photos must not go through next/image
                <img src={assetUrl(tripId, m.id, "thumb")} alt={m.caption ?? m.filename} loading="lazy"
                     className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]" />
              ) : (
                <div className="flex h-full w-full flex-col items-center justify-center gap-1 p-2 text-[--color-muted]">
                  <span className="rounded border border-current px-1.5 text-[10px] font-semibold">{FORMAT_LABEL[m.format]}</span>
                  <span className="line-clamp-2 break-all text-[10px]">{m.filename}</span>
                </div>
              )}
              {m.live && <span className="absolute left-1.5 top-1.5"><LiveBadge /></span>}
              {(taken || m.location) && (
                <div className="pointer-events-none absolute inset-x-0 bottom-0 translate-y-1 bg-gradient-to-t from-black/70 to-transparent px-2 pb-1.5 pt-6 text-left text-[10px] leading-tight text-white opacity-0 transition-all group-hover:translate-y-0 group-hover:opacity-100">
                  {m.location && <p className="truncate font-medium">{m.location}</p>}
                  {taken && <p className="truncate text-white/80">{taken}</p>}
                </div>
              )}
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <div
      className="space-y-3"
      onDragOver={(e) => { if (readOnly) return; e.preventDefault(); setDragOver(true); }}
      onDragLeave={(e) => { if (e.currentTarget === e.target) setDragOver(false); }}
      onDrop={(e) => { if (readOnly) return; e.preventDefault(); setDragOver(false); if (!uploading) void upload(e.dataTransfer.files); }}
    >
      <datalist id={`${suggestionsId}-batch`}>
        {locationSuggestions.map((l) => <option key={l} value={l} />)}
      </datalist>

      {/* Upload */}
      {readOnly ? (
        <p className="rounded-md bg-[--color-border]/40 px-3 py-1.5 text-xs text-[--color-muted]">
          View only — you can browse and download these photos.
        </p>
      ) : (
      <div className={`rounded-lg border border-dashed p-3 transition-colors ${
        dragOver ? "border-[--color-primary] bg-[--color-primary]/5" : "border-[--color-border]"
      }`}>
        <div className="flex flex-wrap items-center gap-2">
          <button onClick={() => inputRef.current?.click()} disabled={uploading}
                  className="flex items-center gap-1.5 rounded-md bg-black px-3 py-1.5 text-xs font-medium text-white hover:bg-gray-800 disabled:opacity-50 dark:bg-white dark:text-black dark:hover:bg-gray-100">
            <ImagePlus className="h-3.5 w-3.5" />
            {uploading ? "Uploading…" : "Add photos"}
          </button>
          <div className="flex items-center gap-1.5">
            <MapPin className="h-3.5 w-3.5 text-[--color-muted]" />
            <input value={batchLocation} onChange={(e) => setBatchLocation(e.target.value)}
                   list={`${suggestionsId}-batch`} maxLength={200} placeholder="Location (optional)"
                   className="w-40 rounded-md border border-[--color-border] bg-[--color-surface] px-2 py-1 text-xs outline-none focus:border-[--color-primary]" />
            <input type="date" value={batchDate} onChange={(e) => setBatchDate(e.target.value)}
                   title="Date (optional)"
                   className="rounded-md border border-[--color-border] bg-[--color-surface] px-2 py-1 text-xs outline-none focus:border-[--color-primary]" />
          </div>
        </div>
        <p className="mt-2 text-[11px] text-[--color-muted]">
          or drop here · JPEG, PNG, HEIC/HEIF, RAW/DNG · max 8 MB each · Live Photos: include the .mov with the same name ·
          location/date apply to this upload · not visible to chat
        </p>
        <input ref={inputRef} type="file" multiple accept={PHOTO_ACCEPT} className="hidden"
               onChange={(e) => e.target.files && void upload(e.target.files)} />
        {progress && (
          <div className="mt-2 space-y-1">
            <div className="h-1 overflow-hidden rounded-full bg-[--color-border]">
              <div className="h-full bg-black transition-all dark:bg-white"
                   style={{ width: `${(progress.done / progress.total) * 100}%` }} />
            </div>
            <p className="truncate text-[11px] text-[--color-muted]">
              {progress.done + 1} of {progress.total} · {progress.name}
            </p>
          </div>
        )}
      </div>
      )}

      {error && (
        <div className="flex items-start justify-between gap-2 rounded-md border border-red-500/30 bg-red-500/5 px-3 py-2">
          <p className="whitespace-pre-line text-xs text-red-500">{error}</p>
          <button onClick={() => setError(null)} className="text-red-500"><X className="h-3.5 w-3.5" /></button>
        </div>
      )}

      {memories.length > 0 && (
        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[--color-muted]" />
            <input value={query} onChange={(e) => setQuery(e.target.value)}
                   placeholder="Search caption, location or file name…"
                   className="w-full rounded-md border border-[--color-border] bg-[--color-surface] py-1.5 pl-8 pr-8 text-sm outline-none focus:border-[--color-primary]" />
            {query && (
              <button onClick={() => setQuery("")} className="absolute right-2 top-1/2 -translate-y-1/2 text-[--color-muted]">
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          <span className="shrink-0 text-[11px] text-[--color-muted]">
            {memories.length} photo{memories.length === 1 ? "" : "s"}
          </span>
        </div>
      )}

      {content}

      {viewerIndex >= 0 && (
        <Viewer
          tripId={tripId}
          list={visible}
          index={viewerIndex}
          setIndex={(i) => setViewerId(visible[i]?.id ?? null)}
          onClose={() => setViewerId(null)}
          onChanged={(m) => setMemories((all) => all.map((x) => (x.id === m.id ? m : x)))}
          onDeleted={(id) => {
            const i = visible.findIndex((x) => x.id === id);
            const nextId = visible[i + 1]?.id ?? visible[i - 1]?.id ?? null;
            setMemories((all) => all.filter((x) => x.id !== id));
            setViewerId(nextId);
          }}
          locationSuggestions={locationSuggestions}
          suggestionsId={suggestionsId}
          readOnly={readOnly}
        />
      )}
    </div>
  );
}
