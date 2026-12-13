"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  ArrowLeft, ChevronDown, ChevronRight, Download, Eye, Folder, LayoutGrid, List, Maximize2, Minimize2, Search, Tag,
  Trash2, Upload, X,
} from "lucide-react";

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
const DRAG_TYPE = "application/x-travel-file-id";
const VIEW_KEY  = "travel-files-view";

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
  const [fullscreen, setFullscreen] = useState(false);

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
    <div className={`fixed inset-0 z-[10000] flex items-center justify-center bg-black/40 backdrop-blur-sm ${fullscreen ? "" : "p-4"}`}
         onClick={onClose}>
      <div className={`flex w-full flex-col overflow-hidden bg-[--color-surface-raised] shadow-2xl ${fullscreen ? "h-full" : "h-[88vh] max-w-4xl rounded-xl border border-[--color-border]"}`}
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
            <button onClick={() => setFullscreen((v) => !v)}
                    className="rounded-md p-1.5 text-[--color-muted] hover:bg-[--color-border]/50"
                    title={fullscreen ? "Exit full screen" : "Full screen"}>
              {fullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
            </button>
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

type ViewMode = "grid" | "list";

const iconBtn = "rounded-md p-1.5 text-[--color-muted] hover:bg-[--color-border]/50";

function FolderGlyph({ className = "h-12 w-12" }: { className?: string }) {
  return <Folder className={`${className} fill-sky-400/80 text-sky-500`} strokeWidth={1.25} />;
}

/**
 * Finder-style browser: each category label is a folder, uncategorised files sit at the top
 * level. Two views — an icon grid you click into, and a list where folders expand in place.
 * Drag a file onto a folder to move it there; drop files from your computer onto a folder to
 * upload straight into that category.
 */
export function TravelFilesTab({ tripId, readOnly = false }: { tripId: string; readOnly?: boolean }) {
  const [files, setFiles]           = useState<TravelFile[]>([]);
  const [allCategories, setAllCats] = useState<string[]>([]);
  const [loading, setLoading]       = useState(true);
  const [error, setError]           = useState<string | null>(null);
  const [query, setQuery]           = useState("");
  const [uploadCat, setUploadCat]   = useState("");
  const [uploading, setUploading]   = useState(false);
  const [dragOver, setDragOver]     = useState(false);
  const [dropFolder, setDropFolder] = useState<string | null>(null);
  const [editingId, setEditingId]   = useState<string | null>(null);
  const [preview, setPreview]       = useState<TravelFile | null>(null);
  const [view, setView]             = useState<ViewMode>("grid");
  const [openFolder, setOpenFolder] = useState<string | null>(null);   // grid view
  const [expanded, setExpanded]     = useState<Set<string>>(new Set()); // list view
  const inputRef = useRef<HTMLInputElement>(null);
  const suggestionsId = `travel-file-cats-${tripId}`;

  useEffect(() => {
    const saved = localStorage.getItem(VIEW_KEY);
    if (saved === "grid" || saved === "list") setView(saved);
  }, []);
  function changeView(v: ViewMode) {
    setView(v);
    localStorage.setItem(VIEW_KEY, v);
  }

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

  const byName = (a: TravelFile, b: TravelFile) =>
    a.filename.localeCompare(b.filename, undefined, { numeric: true, sensitivity: "base" });

  const folders = useMemo(() => {
    const m = new Map<string, TravelFile[]>();
    for (const f of files) if (f.category) m.set(f.category, [...(m.get(f.category) ?? []), f]);
    return [...m.entries()]
      .sort(([a], [b]) => a.localeCompare(b, undefined, { sensitivity: "base" }))
      .map(([name, list]) => ({ name, files: list.sort(byName) }));
  }, [files]);
  const looseFiles = useMemo(() => files.filter((f) => !f.category).sort(byName), [files]);

  // A folder disappears when its last file is moved/deleted — step back out of it.
  useEffect(() => {
    if (openFolder && !folders.some((f) => f.name === openFolder)) {
      setOpenFolder(null);
      setUploadCat("");
    }
  }, [folders, openFolder]);

  const q = query.trim().toLowerCase();
  const results = useMemo(
    () => q
      ? files.filter((f) => f.filename.toLowerCase().includes(q) || (f.category ?? "").toLowerCase().includes(q))
          .sort(byName)
      : [],
    [files, q],
  );

  function enterFolder(name: string | null) {
    setOpenFolder(name);
    setUploadCat(name ?? "");   // uploads made inside a folder land in it by default
    setEditingId(null);
  }

  function toggleExpanded(name: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name); else next.add(name);
      return next;
    });
  }

  async function uploadFiles(list: FileList | File[], category = uploadCat) {
    setError(null);
    const problems: string[] = [];
    const ok = Array.from(list).filter((f) => {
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
        if (category.trim()) form.append("category", category.trim());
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

  // ── drag & drop ──────────────────────────────────────────────────────────

  const fileDragProps = (f: TravelFile) => readOnly ? {} : ({
    draggable: true,
    onDragStart: (e: React.DragEvent) => {
      e.dataTransfer.setData(DRAG_TYPE, f.id);
      e.dataTransfer.effectAllowed = "move";
    },
  });

  /** Drop target that moves a dragged file into `category` (null = top level), or uploads OS files into it. */
  const dropProps = (category: string | null, key: string) => readOnly ? {} : ({
    onDragOver: (e: React.DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setDropFolder(key);
    },
    onDragLeave: (e: React.DragEvent) => {
      e.stopPropagation();
      setDropFolder((cur) => (cur === key ? null : cur));
    },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setDropFolder(null);
      setDragOver(false);
      const id = e.dataTransfer.getData(DRAG_TYPE);
      if (id) {
        const f = files.find((x) => x.id === id);
        if (f) void saveCategory(f, category ?? "");
      } else if (e.dataTransfer.files.length) {
        void uploadFiles(e.dataTransfer.files, category ?? "");
      }
    },
  });

  // ── pieces ───────────────────────────────────────────────────────────────

  const PILL_SET   = "rounded-full bg-[--color-primary]/10 px-2 py-0.5 text-[--color-primary] hover:bg-[--color-primary]/20";
  const PILL_EMPTY = "rounded-full border border-dashed border-[--color-border] px-2 py-0.5 hover:border-[--color-primary]/50";

  function categoryPill(f: TravelFile) {
    if (readOnly) {
      return f.category
        ? <span className="rounded-full bg-[--color-primary]/10 px-2 py-0.5 text-[--color-primary]">{f.category}</span>
        : null;
    }
    if (editingId === f.id) {
      return (
        <CategoryEditor value={f.category} suggestionsId={suggestionsId}
                        onSave={(v) => void saveCategory(f, v)}
                        onCancel={() => setEditingId(null)} />
      );
    }
    return (
      <button onClick={(e) => { e.stopPropagation(); setEditingId(f.id); }} title="Move to folder / edit category"
              className={f.category ? PILL_SET : PILL_EMPTY}>
        {f.category ?? "+ category"}
      </button>
    );
  }

  const actions = (f: TravelFile) => (
    <div className="flex shrink-0 items-center gap-0.5">
      <button onClick={(e) => { e.stopPropagation(); setPreview(f); }} title="Preview" className={iconBtn}>
        <Eye className="h-3.5 w-3.5" />
      </button>
      <button onClick={(e) => { e.stopPropagation(); void download(f); }} title="Download" className={iconBtn}>
        <Download className="h-3.5 w-3.5" />
      </button>
      {!readOnly && (
        <button onClick={(e) => { e.stopPropagation(); void remove(f); }} title="Delete"
                className="rounded-md p-1.5 text-[--color-muted] hover:bg-red-500/10 hover:text-red-500">
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );

  const fileRow = (f: TravelFile, indent = false, showCategory = true) => (
    <li key={f.id} {...fileDragProps(f)}
        className={`flex items-center gap-3 py-2 pr-3 ${indent ? "pl-10" : "pl-3"} hover:bg-[--color-border]/20`}>
      <span className="text-base">{TYPE_ICON[f.fileType]}</span>
      <div className="min-w-0 flex-1">
        <button onClick={() => setPreview(f)}
                className="block max-w-full truncate text-left text-sm font-medium hover:text-[--color-primary]">
          {f.filename}
        </button>
        <div className="mt-0.5 flex items-center gap-2 text-[11px] text-[--color-muted]">
          {showCategory && categoryPill(f)}
          <span>{formatSize(f.sizeBytes)}</span>
          <span>{new Date(f.createdAt).toLocaleDateString()}</span>
          {!showCategory && editingId === f.id && categoryPill(f)}
          {!showCategory && editingId !== f.id && !readOnly && (
            <button onClick={() => setEditingId(f.id)} className="hover:text-[--color-primary]"
                    title="Move to another folder">
              Move…
            </button>
          )}
        </div>
      </div>
      {actions(f)}
    </li>
  );

  const fileTile = (f: TravelFile) => (
    <div key={f.id} {...fileDragProps(f)}
         onClick={() => setPreview(f)}
         className="group relative flex cursor-pointer flex-col items-center gap-1.5 rounded-lg p-2 text-center hover:bg-[--color-border]/30">
      <span className="text-4xl leading-none">{TYPE_ICON[f.fileType]}</span>
      <p className="line-clamp-2 w-full break-words text-xs" title={f.filename}>{f.filename}</p>
      <p className="text-[10px] text-[--color-muted]">{formatSize(f.sizeBytes)}</p>
      {editingId === f.id ? (
        <div onClick={(e) => e.stopPropagation()}>{categoryPill(f)}</div>
      ) : (
        <div className="absolute right-1 top-1 hidden items-center rounded-md bg-[--color-surface-raised] shadow-sm group-hover:flex">
          {!readOnly && (
            <button onClick={(e) => { e.stopPropagation(); setEditingId(f.id); }} title="Move to folder"
                    className={iconBtn}>
              <Tag className="h-3.5 w-3.5" />
            </button>
          )}
          <button onClick={(e) => { e.stopPropagation(); void download(f); }} title="Download" className={iconBtn}>
            <Download className="h-3.5 w-3.5" />
          </button>
          {!readOnly && (
            <button onClick={(e) => { e.stopPropagation(); void remove(f); }} title="Delete"
                    className="rounded-md p-1.5 text-[--color-muted] hover:bg-red-500/10 hover:text-red-500">
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      )}
    </div>
  );

  const folderTile = (name: string, count: number) => (
    <div key={`folder:${name}`} {...dropProps(name, name)}
         onClick={() => enterFolder(name)}
         className={`flex cursor-pointer flex-col items-center gap-1.5 rounded-lg p-2 text-center transition-colors ${
           dropFolder === name ? "bg-[--color-primary]/15 ring-2 ring-[--color-primary]" : "hover:bg-[--color-border]/30"
         }`}>
      <FolderGlyph />
      <p className="line-clamp-2 w-full break-words text-xs font-medium" title={name}>{name}</p>
      <p className="text-[10px] text-[--color-muted]">{count} item{count !== 1 ? "s" : ""}</p>
    </div>
  );

  const grid = "grid grid-cols-[repeat(auto-fill,minmax(110px,1fr))] gap-2";

  // ── views ────────────────────────────────────────────────────────────────

  function renderGrid() {
    if (openFolder) {
      const folder = folders.find((f) => f.name === openFolder);
      return (
        <div className={grid}>{folder?.files.map(fileTile)}</div>
      );
    }
    return (
      <div className={grid}>
        {folders.map((f) => folderTile(f.name, f.files.length))}
        {looseFiles.map(fileTile)}
      </div>
    );
  }

  function renderList() {
    return (
      <ul className="divide-y divide-[--color-border] rounded-lg border border-[--color-border]">
        {folders.map((folder) => {
          const open = expanded.has(folder.name);
          return (
            <li key={`folder:${folder.name}`}>
              <div {...dropProps(folder.name, folder.name)}
                   onClick={() => toggleExpanded(folder.name)}
                   className={`flex cursor-pointer select-none items-center gap-2 px-3 py-2 ${
                     dropFolder === folder.name ? "bg-[--color-primary]/15" : "hover:bg-[--color-border]/20"
                   }`}>
                {open
                  ? <ChevronDown className="h-3.5 w-3.5 text-[--color-muted]" />
                  : <ChevronRight className="h-3.5 w-3.5 text-[--color-muted]" />}
                <FolderGlyph className="h-5 w-5" />
                <span className="flex-1 truncate text-sm font-medium">{folder.name}</span>
                <span className="text-[11px] text-[--color-muted]">
                  {folder.files.length} item{folder.files.length !== 1 ? "s" : ""}
                </span>
              </div>
              {open && (
                <ul className="divide-y divide-[--color-border]/60 border-t border-[--color-border]/60">
                  {folder.files.map((f) => fileRow(f, true, false))}
                </ul>
              )}
            </li>
          );
        })}
        {looseFiles.map((f) => fileRow(f))}
      </ul>
    );
  }

  function renderSearchResults() {
    if (results.length === 0) {
      return <p className="py-8 text-center text-sm text-[--color-muted]">No files match “{query.trim()}”.</p>;
    }
    return (
      <div className="space-y-1.5">
        <p className="text-[11px] text-[--color-muted]">{results.length} result{results.length === 1 ? "" : "s"}</p>
        <ul className="divide-y divide-[--color-border] rounded-lg border border-[--color-border]">
          {results.map((f) => fileRow(f))}
        </ul>
      </div>
    );
  }

  function renderContent() {
    if (loading) {
      return <p className="py-8 text-center text-sm text-[--color-muted]">Loading…</p>;
    }
    if (files.length === 0) {
      return (
        <div className="flex flex-col items-center gap-2 py-10 text-center">
          <span className="text-3xl opacity-40">📎</span>
          <p className="text-sm text-[--color-muted]">
            {readOnly
              ? "No files have been added to this trip yet."
              : "No files yet — upload tickets, bookings or itineraries. Give them a category to group them into folders."}
          </p>
        </div>
      );
    }
    if (q) return renderSearchResults();
    return view === "grid" ? renderGrid() : renderList();
  }

  const viewBtn = (v: ViewMode, Icon: typeof List, label: string) => (
    <button onClick={() => changeView(v)} title={label}
            className={`rounded-md p-1.5 ${view === v
              ? "bg-[--color-primary]/10 text-[--color-primary]"
              : "text-[--color-muted] hover:bg-[--color-border]/50"}`}>
      <Icon className="h-4 w-4" />
    </button>
  );

  return (
    <div className="space-y-3"
         onDragOver={(e) => { if (!readOnly && !e.dataTransfer.types.includes(DRAG_TYPE)) { e.preventDefault(); setDragOver(true); } }}
         onDragLeave={(e) => { if (e.currentTarget === e.target) setDragOver(false); }}
         onDrop={(e) => {
           e.preventDefault();
           setDragOver(false);
           if (!readOnly && !e.dataTransfer.types.includes(DRAG_TYPE) && e.dataTransfer.files.length) {
             void uploadFiles(e.dataTransfer.files);
           }
         }}>
      <datalist id={suggestionsId}>
        {allCategories.map((c) => <option key={c} value={c} />)}
      </datalist>

      {/* Upload */}
      {readOnly ? (
        <p className="rounded-md bg-[--color-border]/40 px-3 py-1.5 text-xs text-[--color-muted]">
          View only — you can preview and download these files.
        </p>
      ) : (
      <div className={`rounded-lg border border-dashed p-3 transition-colors ${
             dragOver ? "border-[--color-primary] bg-[--color-primary]/5" : "border-[--color-border]"
           }`}>
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => inputRef.current?.click()}
            disabled={uploading}
            className="flex items-center gap-1.5 rounded-md bg-black px-3 py-1.5 text-xs font-medium text-white hover:bg-gray-800 disabled:opacity-50 dark:bg-white dark:text-black dark:hover:bg-gray-100"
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
              placeholder="Folder / category (optional)"
              className="w-52 rounded-md border border-[--color-border] bg-[--color-surface] px-2 py-1 text-xs outline-none focus:border-[--color-primary]"
            />
          </div>
          <p className="text-[11px] text-[--color-muted]">
            or drop here · PDF, HTML, Markdown, TXT · max 8 MB each · not visible to chat
          </p>
        </div>
        <input ref={inputRef} type="file" multiple accept={ACCEPT} className="hidden"
               onChange={(e) => e.target.files && void uploadFiles(e.target.files)} />
      </div>
      )}

      {error && (
        <div className="flex items-start justify-between gap-2 rounded-md border border-red-500/30 bg-red-500/5 px-3 py-2">
          <p className="whitespace-pre-line text-xs text-red-500">{error}</p>
          <button onClick={() => setError(null)} className="text-red-500"><X className="h-3.5 w-3.5" /></button>
        </div>
      )}

      {/* Toolbar: breadcrumb · search · view toggle */}
      {files.length > 0 && (
        <div className="flex items-center gap-2">
          {view === "grid" && !q && (
            <div className="flex min-w-0 shrink items-center gap-1 text-sm">
              <button onClick={() => enterFolder(null)} disabled={!openFolder} title="Back"
                      className={`${iconBtn} disabled:opacity-30`}>
                <ArrowLeft className="h-4 w-4" />
              </button>
              <button {...dropProps(null, "__root__")} onClick={() => enterFolder(null)}
                      className={`rounded px-1 ${openFolder ? "text-[--color-muted] hover:text-[--color-primary]" : "font-semibold"} ${
                        dropFolder === "__root__" ? "bg-[--color-primary]/15" : ""}`}>
                All files
              </button>
              {openFolder && (
                <>
                  <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[--color-muted]" />
                  <span className="truncate font-semibold">{openFolder}</span>
                </>
              )}
            </div>
          )}
          <div className="relative min-w-0 flex-1">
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
          <div className="flex shrink-0 items-center rounded-md border border-[--color-border] p-0.5">
            {viewBtn("grid", LayoutGrid, "Icons")}
            {viewBtn("list", List, "List")}
          </div>
        </div>
      )}

      {/* Content */}
      {renderContent()}

      {files.length > 0 && !q && !readOnly && (
        <p className="text-[11px] text-[--color-muted]">
          Tip: drag a file onto a folder to move it{view === "grid" ? " (or onto “All files” to un-file it)" : ""}.
        </p>
      )}

      {preview && <PreviewModal tripId={tripId} file={preview} onClose={() => setPreview(null)} />}
    </div>
  );
}
