"use client";

import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CornerLeftUp, Download, File as FileIcon, Folder, RefreshCw, X } from "lucide-react";
import { fetchSandboxDirectory, fetchSandboxFile } from "@/lib/api";
import { UntrustedHtml, UntrustedMarkdown } from "@/components/ui/UntrustedPreview";
import type { SandboxDirectory, SandboxFileEntry } from "@/types/agent";

const HOME = "/workspace";
/** Longer text is cut for display (downloading still gives the whole file). */
const MAX_TEXT_CHARS = 500_000;

// SVG is deliberately not here: as a blob: URL opened in its own tab it would run scripts on our origin.
const IMAGE_TYPES: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif",
  webp: "image/webp", avif: "image/avif", bmp: "image/bmp", ico: "image/x-icon",
};

const join = (dir: string, name: string) => (dir === "/" ? `/${name}` : `${dir}/${name}`);
const parentOf = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";

function formatSize(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ── Preview ───────────────────────────────────────────────────────────────────

type Loaded = { blob: Blob } & (
  | { kind: "image" | "pdf"; url: string }
  | { kind: "html" | "markdown" | "text"; text: string; truncated: boolean }
  | { kind: "binary" }
);

async function loadPreview(blob: Blob, name: string): Promise<Loaded> {
  const ext = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toLowerCase() : "";
  const imageType = IMAGE_TYPES[ext];
  if (imageType) return { kind: "image", blob, url: URL.createObjectURL(new Blob([blob], { type: imageType })) };
  if (ext === "pdf") return { kind: "pdf", blob, url: URL.createObjectURL(new Blob([blob], { type: "application/pdf" })) };

  // Same heuristic as git: a NUL byte near the start means it isn't text.
  const head = new Uint8Array(await blob.slice(0, 8000).arrayBuffer());
  if (head.includes(0)) return { kind: "binary", blob };

  const full = await blob.text();
  const truncated = full.length > MAX_TEXT_CHARS;
  const kind = ext === "html" || ext === "htm" || ext === "svg" ? "html"
    : ext === "md" || ext === "markdown" ? "markdown" : "text";
  return { kind, blob, text: truncated ? full.slice(0, MAX_TEXT_CHARS) : full, truncated };
}

const iconBtn = "rounded-md p-1.5 text-[--color-muted] hover:bg-[--color-border]/50 disabled:opacity-40";

function PreviewModal({ sandboxId, path, onClose }: { sandboxId: string; path: string; onClose: () => void }) {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showSource, setShowSource] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let url: string | null = null;
    fetchSandboxFile(sandboxId, path)
      .then((blob) => loadPreview(blob, name))
      .then((result) => {
        if ("url" in result) url = result.url;
        if (!cancelled) setLoaded(result);
        else if (url) URL.revokeObjectURL(url);
      })
      .catch((err: Error) => { if (!cancelled) setError(err.message); });
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [sandboxId, path, name]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const rendered = loaded?.kind === "html" || loaded?.kind === "markdown";

  return createPortal(
    <div className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/40 p-4 backdrop-blur-sm" onClick={onClose}>
      <div
        role="dialog" aria-modal="true" aria-label={name}
        className="flex h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-[--color-border] bg-[--color-surface-raised] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 border-b border-[--color-border] px-4 py-2.5">
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold">{name}</p>
            <p className="truncate font-mono text-[10px] text-[--color-muted]">{path}</p>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {rendered && (
              <button onClick={() => setShowSource((v) => !v)} className="rounded-md px-2 py-1 text-xs text-[--color-muted] hover:bg-[--color-border]/50">
                {showSource ? "Preview" : "Source"}
              </button>
            )}
            <button onClick={() => loaded && downloadBlob(loaded.blob, name)} disabled={!loaded} className={iconBtn} title="Download">
              <Download className="h-4 w-4" />
            </button>
            <button onClick={onClose} className={iconBtn} title="Close"><X className="h-4 w-4" /></button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-auto bg-[--color-surface]">
          {error && <p className="p-6 text-sm text-red-500">{error}</p>}
          {!error && !loaded && <p className="p-6 text-sm text-[--color-muted]">Loading…</p>}
          {loaded?.kind === "image" && (
            // eslint-disable-next-line @next/next/no-img-element -- blob: URL, nothing for next/image to optimise
            <img src={loaded.url} alt={name} className="mx-auto max-h-full max-w-full object-contain p-4" />
          )}
          {loaded?.kind === "pdf" && <iframe src={loaded.url} title={name} className="h-full w-full border-0" />}
          {loaded?.kind === "binary" && (
            <p className="p-6 text-sm text-[--color-muted]">
              Binary file ({formatSize(loaded.blob.size)}) — no preview. You can download it instead.
            </p>
          )}
          {loaded && "text" in loaded && (
            <>
              {loaded.truncated && (
                <p className="border-b border-[--color-border] px-6 py-2 text-xs text-[--color-muted]">
                  Large file — showing the beginning only. Download it to see everything.
                </p>
              )}
              {loaded.kind === "html" && !showSource ? <UntrustedHtml html={loaded.text} title={name} />
                : loaded.kind === "markdown" && !showSource ? <UntrustedMarkdown text={loaded.text} />
                : loaded.text === "" ? <p className="p-6 text-sm text-[--color-muted]">This file is empty.</p>
                : <pre className="whitespace-pre-wrap break-words p-6 font-mono text-xs">{loaded.text}</pre>}
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

// ── Browser ───────────────────────────────────────────────────────────────────

/** Read-only file browser. `refreshKey` changing (e.g. a command finished) reloads the open folder. */
export function SandboxFiles({ sandboxId, refreshKey }: { sandboxId: string; refreshKey: string }) {
  const [path, setPath] = useState(HOME);
  const [dir, setDir] = useState<SandboxDirectory | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [previewPath, setPreviewPath] = useState<string | null>(null);
  const latest = useRef(0);

  const load = useCallback(async () => {
    const request = ++latest.current; // a slow response for a folder already left must not win
    setLoading(true);
    try {
      const result = await fetchSandboxDirectory(sandboxId, path);
      if (request !== latest.current) return;
      setDir(result);
      setError(null);
    } catch (err) {
      if (request !== latest.current) return;
      setDir(null);
      setError((err as Error).message);
    } finally {
      if (request === latest.current) setLoading(false);
    }
  }, [sandboxId, path]);

  useEffect(() => {
    const requests = latest;
    load();
    return () => { requests.current++; };
  }, [load, refreshKey]);

  const closePreview = useCallback(() => setPreviewPath(null), []);

  function open(entry: SandboxFileEntry) {
    const target = join(path, entry.name);
    if (entry.type === "DIRECTORY") setPath(target);
    else if (entry.type === "FILE") setPreviewPath(target);
  }

  const parts = path.split("/").filter(Boolean);
  // While the next folder loads, don't show (clickable) entries of the previous one.
  const shown = dir?.path === path ? dir : null;

  return (
    <div className="overflow-hidden rounded-md border border-[--color-border]">
      <div className="flex items-center gap-1 border-b border-[--color-border] bg-[--color-surface-raised] px-2 py-1">
        <button onClick={() => setPath(parentOf(path))} disabled={path === "/"} className={iconBtn} title="Up one folder">
          <CornerLeftUp className="h-3.5 w-3.5" />
        </button>
        <nav aria-label="Folder path" className="flex min-w-0 flex-1 items-center overflow-x-auto whitespace-nowrap font-mono text-xs">
          <button onClick={() => setPath("/")} className="rounded px-1 hover:bg-[--color-border]/50">/</button>
          {parts.map((part, i) => {
            const to = `/${parts.slice(0, i + 1).join("/")}`;
            return (
              <Fragment key={to}>
                {i > 0 && <span className="text-[--color-muted]">/</span>}
                <button onClick={() => setPath(to)} className="rounded px-1 hover:bg-[--color-border]/50">{part}</button>
              </Fragment>
            );
          })}
        </nav>
        <button onClick={load} disabled={loading} className={iconBtn} title="Refresh">
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
        </button>
      </div>

      <div className="max-h-80 overflow-y-auto">
        {error ? <p className="p-4 text-xs text-red-500">{error}</p>
          : !shown ? <p className="p-4 text-xs text-[--color-muted]">Loading…</p>
          : shown.entries.length === 0 ? <p className="p-4 text-xs text-[--color-muted]">This folder is empty.</p>
          : (
            <ul className="divide-y divide-[--color-border]">
              {shown.entries.map((entry) => (
                <li key={entry.name}>
                  <button
                    onClick={() => open(entry)}
                    disabled={entry.type === "OTHER"}
                    title={entry.type === "OTHER" ? "Not a regular file" : entry.name}
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs enabled:hover:bg-[--color-border]/40 disabled:opacity-50"
                  >
                    {entry.type === "DIRECTORY"
                      ? <Folder className="h-3.5 w-3.5 shrink-0 fill-sky-400/80 text-sky-500" />
                      : <FileIcon className="h-3.5 w-3.5 shrink-0 text-[--color-muted]" />}
                    <span className="min-w-0 flex-1 truncate">
                      {entry.name}
                      {entry.symlink && <span className="ml-1 text-[--color-muted]">(link)</span>}
                    </span>
                    {entry.type === "FILE" && !entry.symlink && (
                      <span className="shrink-0 text-[--color-muted]">{formatSize(entry.size)}</span>
                    )}
                    <span className="hidden w-36 shrink-0 text-right text-[--color-muted] sm:block">
                      {new Date(entry.modifiedAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        {shown?.truncated && (
          <p className="border-t border-[--color-border] px-3 py-2 text-xs text-[--color-muted]">
            This folder has more files than can be listed here.
          </p>
        )}
      </div>

      {previewPath && <PreviewModal key={previewPath} sandboxId={sandboxId} path={previewPath} onClose={closePreview} />}
    </div>
  );
}
