"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Download, Eye, Search, Tag, Trash2, Upload, X } from "lucide-react";

// ── Types & API ────────────────────────────────────────────────────────────────

type FileType = "pdf" | "html" | "markdown" | "text";

interface TravelFile {
  id: string;
  tripId: string;
  filename: string;
  category: string | null;
  fileType: FileType;
  sizeBytes: number;
  createdAt: string;
}

const MAX_BYTES = 8 * 1024 * 1024;
const ACCEPT = ".pdf,.html,.htm,.md,.markdown,.txt";
const ALLOWED_EXT = new Set(["pdf", "html", "htm", "md", "markdown", "txt"]);
const UNCATEGORISED = "__none__";

const TYPE_ICON: Record<FileType, string> = { pdf: "📕", html: "🌐", markdown: "📝", text: "📄" };

const base = (tripId: string) => `/api/travel/${encodeURIComponent(tripId)}/files`;
const one  = (tripId: string, fileId: string) => `${base(tripId)}/${encodeURIComponent(fileId)}`;

async function errorText(res: Response): Promise<string> {
  try {
    const j = (await res.json()) as { error?: string };
    if (j.error) return j.error;
  } catch { /* not JSON */ }
  return res.status === 413 ? "File exceeds 8 MB limit" : `Request failed (${res.status})`;
}

function formatSize(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function extOf(name: string) {
  const i = name.lastIndexOf(".");
  return i >= 0 ? name.slice(i + 1).toLowerCase() : "";
}

// ── Preview content ────────────────────────────────────────────────────────────

/**
 * Uploaded HTML is untrusted. It's rendered in an iframe with an empty `sandbox` (opaque
 * origin, no scripts, forms, popups or top navigation), and a CSP <meta> is injected first
 * so the document can't load remote resources either (no tracking pixels / IP leaks).
 * Extra CSP policies in the file itself can only tighten this, never loosen it.
 */
const HTML_PREVIEW_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:";

function htmlSrcDoc(html: string) {
  return `<meta http-equiv="Content-Security-Policy" content="${HTML_PREVIEW_CSP}">` +
         `<meta name="referrer" content="no-referrer">` + html;
}

type Loaded =
  | { kind: "pdf"; url: string; blob: Blob }
  | { kind: "text" | "html" | "markdown"; text: string; blob: Blob };

function PreviewModal({ tripId, file, onClose }: {
  tripId: string; file: TravelFile; onClose: () => void;
}) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError]   = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | null = null;
    (async () => {
      const res = await fetch(`${one(tripId, file.id)}/content`);
      if (!res.ok) { if (!cancelled) setError(`Could not load file (${res.status})`); return; }
      const blob = await res.blob();
      if (cancelled) return;
      if (file.fileType === "pdf") {
        objectUrl = URL.createObjectURL(new Blob([blob], { type: "application/pdf" }));
        setLoaded({ kind: "pdf", url: objectUrl, blob });
      } else {
        setLoaded({ kind: file.fileType, text: await blob.text(), blob });
      }
    })().catch(() => { if (!cancelled) setError("Could not load file"); });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [tripId, file.id, file.fileType]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopPropagation(); onClose(); }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  function download() {
    if (!loaded) return;
    const url = URL.createObjectURL(loaded.blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = file.filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return createPortal(
    <div className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/40 backdrop-blur-sm p-4"
         onClick={onClose}>
      <div className="flex h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-[--color-border] bg-[--color-surface-raised] shadow-2xl"
           onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between gap-3 border-b border-[--color-border] px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <span>{TYPE_ICON[file.fileType]}</span>
            <p className="truncate text-sm font-semibold">{file.filename}</p>
            {file.category && (
              <span className="shrink-0 rounded-full bg-[--color-primary]/10 px-2 py-0.5 text-[11px] text-[--color-primary]">
                {file.category}
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button onClick={download} disabled={!loaded}
                    className="rounded-md p-1.5 text-[--color-muted] hover:bg-[--color-border]/50 disabled:opacity-40"
                    title="Download">
              <Download className="h-4 w-4" />
            </button>
            <button onClick={onClose} className="rounded-md p-1.5 text-[--color-muted] hover:bg-[--color-border]/50"
                    title="Close">
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-auto bg-[--color-surface]">
          {error && <p className="p-6 text-sm text-red-500">{error}</p>}
          {!error && !loaded && <p className="p-6 text-sm text-[--color-muted]">Loading…</p>}
          {loaded?.kind === "pdf" && (
            <iframe src={loaded.url} title={file.filename} className="h-full w-full border-0" />
          )}
          {loaded?.kind === "html" && (
            <iframe
              sandbox=""
              srcDoc={htmlSrcDoc(loaded.text)}
              referrerPolicy="no-referrer"
              title={file.filename}
              className="h-full w-full border-0 bg-white"
            />
          )}
          {loaded?.kind === "markdown" && (
            // No rehype-raw: raw HTML inside the markdown is shown as text, never rendered.
            <div className="prose prose-sm dark:prose-invert max-w-none p-6">
              <ReactMarkdown
                remarkPlugins={[remarkGfm]}
                components={{
                  a: ({ href, children }) => (
                    <a href={href} target="_blank" rel="noopener noreferrer nofollow">{children}</a>
                  ),
                  // Don't fetch remote images from an uploaded doc; show the alt text instead.
                  img: ({ alt }) => <span className="text-[--color-muted]">[image{alt ? `: ${alt}` : ""}]</span>,
                }}
              >
                {loaded.text}
              </ReactMarkdown>
            </div>
          )}
          {loaded?.kind === "text" && (
            <pre className="whitespace-pre-wrap break-words p-6 font-mono text-xs">{loaded.text}</pre>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

// ── Category editor ────────────────────────────────────────────────────────────

function CategoryEditor({ value, suggestionsId, onSave, onCancel }: {
  value: string | null; suggestionsId: string;
  onSave: (v: string) => void; onCancel: () => void;
}) {
  const [draft, setDraft] = useState(value ?? "");
  const done = useRef(false);
  const finish = (save: boolean) => {
    if (done.current) return;
    done.current = true;
    if (save) onSave(draft); else onCancel();
  };
  return (
    <input
      autoFocus
      list={suggestionsId}
      value={draft}
      maxLength={64}
      placeholder="Category (blank to clear)"
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => finish(true)}
      onKeyDown={(e) => {
        if (e.key === "Enter") finish(true);
        if (e.key === "Escape") { e.stopPropagation(); finish(false); }
      }}
      className="w-40 rounded-md border border-[--color-border] bg-[--color-surface] px-2 py-0.5 text-xs outline-none focus:border-[--color-primary]"
    />
  );
}

// ── Main tab ───────────────────────────────────────────────────────────────────

export function TravelFilesTab({ tripId }: { tripId: string }) {
  const [files, setFiles]           = useState<TravelFile[]>([]);
  const [allCategories, setAllCats] = useState<string[]>([]);
  const [loading, setLoading]       = useState(true);
  const [error, setError]           = useState<string | null>(null);
  const [query, setQuery]           = useState("");
  const [catFilter, setCatFilter]   = useState<string | null>(null);
  const [uploadCat, setUploadCat]   = useState("");
  const [uploading, setUploading]   = useState(false);
  const [dragOver, setDragOver]     = useState(false);
  const [editingId, setEditingId]   = useState<string | null>(null);
  const [preview, setPreview]       = useState<TravelFile | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const suggestionsId = `travel-file-cats-${tripId}`;

  const refresh = useCallback(async () => {
    const [fRes, cRes] = await Promise.all([
      fetch(base(tripId)),
      fetch("/api/travel/file-categories"),
    ]);
    if (fRes.ok) setFiles(await fRes.json() as TravelFile[]);
    else setError(await errorText(fRes));
    if (cRes.ok) setAllCats(await cRes.json() as string[]);
    setLoading(false);
  }, [tripId]);

  useEffect(() => { void refresh(); }, [refresh]);

  const tripCategories = useMemo(
    () => [...new Set(files.map((f) => f.category).filter((c): c is string => !!c))]
      .sort((a, b) => a.localeCompare(b)),
    [files],
  );
  const hasUncategorised = files.some((f) => !f.category);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return files.filter((f) => {
      if (catFilter === UNCATEGORISED && f.category) return false;
      if (catFilter && catFilter !== UNCATEGORISED && f.category !== catFilter) return false;
      if (!q) return true;
      return f.filename.toLowerCase().includes(q) || (f.category ?? "").toLowerCase().includes(q);
    });
  }, [files, query, catFilter]);

  async function uploadFiles(list: FileList | File[]) {
    setError(null);
    const picked = Array.from(list);
    const problems: string[] = [];
    const ok = picked.filter((f) => {
      if (!ALLOWED_EXT.has(extOf(f.name))) { problems.push(`${f.name}: only PDF, HTML, Markdown, TXT`); return false; }
      if (f.size > MAX_BYTES) { problems.push(`${f.name}: larger than 8 MB`); return false; }
      if (f.size === 0) { problems.push(`${f.name}: empty file`); return false; }
      return true;
    });
    if (ok.length) {
      setUploading(true);
      for (const f of ok) {
        const form = new FormData();
        form.append("file", f, f.name);
        if (uploadCat.trim()) form.append("category", uploadCat.trim());
        const res = await fetch(base(tripId), { method: "POST", body: form });
        if (!res.ok) problems.push(`${f.name}: ${await errorText(res)}`);
      }
      setUploading(false);
      await refresh();
    }
    if (problems.length) setError(problems.join("\n"));
    if (inputRef.current) inputRef.current.value = "";
  }

  async function saveCategory(file: TravelFile, raw: string) {
    setEditingId(null);
    const category = raw.trim();
    if ((file.category ?? "") === category) return;
    const res = await fetch(one(tripId, file.id), {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ category: category || null }),
    });
    if (!res.ok) setError(await errorText(res));
    await refresh();
  }

  async function remove(file: TravelFile) {
    if (!confirm(`Delete "${file.filename}"? This cannot be undone.`)) return;
    const res = await fetch(one(tripId, file.id), { method: "DELETE" });
    if (!res.ok) setError(await errorText(res));
    await refresh();
  }

  async function download(file: TravelFile) {
    const res = await fetch(`${one(tripId, file.id)}/content`);
    if (!res.ok) { setError(await errorText(res)); return; }
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement("a");
    a.href = url;
    a.download = file.filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const chip = (active: boolean) =>
    `whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[11px] transition-colors ${
      active
        ? "border-[--color-primary] bg-[--color-primary]/10 text-[--color-primary]"
        : "border-[--color-border] text-[--color-muted] hover:border-[--color-primary]/50"
    }`;

  return (
    <div className="space-y-3">
      <datalist id={suggestionsId}>
        {allCategories.map((c) => <option key={c} value={c} />)}
      </datalist>

      {/* Upload */}
      <div
        onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => { e.preventDefault(); setDragOver(false); void uploadFiles(e.dataTransfer.files); }}
        className={`rounded-lg border border-dashed p-3 transition-colors ${
          dragOver ? "border-[--color-primary] bg-[--color-primary]/5" : "border-[--color-border]"
        }`}
      >
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => inputRef.current?.click()}
            disabled={uploading}
            className="flex items-center gap-1.5 rounded-md bg-[--color-primary] px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
          >
            <Upload className="h-3.5 w-3.5" />
            {uploading ? "Uploading…" : "Upload files"}
          </button>
          <div className="flex items-center gap-1.5">
            <Tag className="h-3.5 w-3.5 text-[--color-muted]" />
            <input
              list={suggestionsId}
              value={uploadCat}
              maxLength={64}
              onChange={(e) => setUploadCat(e.target.value)}
              placeholder="Category (optional)"
              className="w-44 rounded-md border border-[--color-border] bg-[--color-surface] px-2 py-1 text-xs outline-none focus:border-[--color-primary]"
            />
          </div>
          <p className="text-[11px] text-[--color-muted]">
            or drop here · PDF, HTML, Markdown, TXT · max 8 MB each · private, not visible to chat
          </p>
        </div>
        <input ref={inputRef} type="file" multiple accept={ACCEPT} className="hidden"
               onChange={(e) => e.target.files && void uploadFiles(e.target.files)} />
      </div>

      {error && (
        <div className="flex items-start justify-between gap-2 rounded-md border border-red-500/30 bg-red-500/5 px-3 py-2">
          <p className="whitespace-pre-line text-xs text-red-500">{error}</p>
          <button onClick={() => setError(null)} className="text-red-500"><X className="h-3.5 w-3.5" /></button>
        </div>
      )}

      {/* Search + category filter */}
      {files.length > 0 && (
        <div className="space-y-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[--color-muted]" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search file name or category…"
              className="w-full rounded-md border border-[--color-border] bg-[--color-surface] py-1.5 pl-8 pr-8 text-sm outline-none focus:border-[--color-primary]"
            />
            {query && (
              <button onClick={() => setQuery("")}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-[--color-muted]">
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          {(tripCategories.length > 0) && (
            <div className="flex gap-1.5 overflow-x-auto pb-0.5">
              <button className={chip(catFilter === null)} onClick={() => setCatFilter(null)}>
                All ({files.length})
              </button>
              {tripCategories.map((c) => (
                <button key={c} className={chip(catFilter === c)}
                        onClick={() => setCatFilter(catFilter === c ? null : c)}>
                  {c} ({files.filter((f) => f.category === c).length})
                </button>
              ))}
              {hasUncategorised && (
                <button className={chip(catFilter === UNCATEGORISED)}
                        onClick={() => setCatFilter(catFilter === UNCATEGORISED ? null : UNCATEGORISED)}>
                  Uncategorised
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* List */}
      {loading ? (
        <p className="py-8 text-center text-sm text-[--color-muted]">Loading…</p>
      ) : files.length === 0 ? (
        <div className="flex flex-col items-center gap-2 py-10 text-center">
          <span className="text-3xl opacity-40">📎</span>
          <p className="text-sm text-[--color-muted]">No files yet — upload tickets, bookings or itineraries.</p>
        </div>
      ) : visible.length === 0 ? (
        <p className="py-8 text-center text-sm text-[--color-muted]">No files match.</p>
      ) : (
        <ul className="divide-y divide-[--color-border] rounded-lg border border-[--color-border]">
          {visible.map((f) => (
            <li key={f.id} className="flex items-center gap-3 px-3 py-2.5">
              <span className="text-lg">{TYPE_ICON[f.fileType]}</span>
              <div className="min-w-0 flex-1">
                <button onClick={() => setPreview(f)}
                        className="block max-w-full truncate text-left text-sm font-medium hover:text-[--color-primary]">
                  {f.filename}
                </button>
                <div className="mt-0.5 flex items-center gap-2 text-[11px] text-[--color-muted]">
                  {editingId === f.id ? (
                    <CategoryEditor value={f.category} suggestionsId={suggestionsId}
                                    onSave={(v) => void saveCategory(f, v)}
                                    onCancel={() => setEditingId(null)} />
                  ) : (
                    <button onClick={() => setEditingId(f.id)} title="Edit category"
                            className={f.category
                              ? "rounded-full bg-[--color-primary]/10 px-2 py-0.5 text-[--color-primary] hover:bg-[--color-primary]/20"
                              : "rounded-full border border-dashed border-[--color-border] px-2 py-0.5 hover:border-[--color-primary]/50"}>
                      {f.category ?? "+ category"}
                    </button>
                  )}
                  <span>{formatSize(f.sizeBytes)}</span>
                  <span>{new Date(f.createdAt).toLocaleDateString()}</span>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-0.5">
                <button onClick={() => setPreview(f)} title="Preview"
                        className="rounded-md p-1.5 text-[--color-muted] hover:bg-[--color-border]/50">
                  <Eye className="h-3.5 w-3.5" />
                </button>
                <button onClick={() => void download(f)} title="Download"
                        className="rounded-md p-1.5 text-[--color-muted] hover:bg-[--color-border]/50">
                  <Download className="h-3.5 w-3.5" />
                </button>
                <button onClick={() => void remove(f)} title="Delete"
                        className="rounded-md p-1.5 text-[--color-muted] hover:bg-red-500/10 hover:text-red-500">
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {preview && <PreviewModal tripId={tripId} file={preview} onClose={() => setPreview(null)} />}
    </div>
  );
}
