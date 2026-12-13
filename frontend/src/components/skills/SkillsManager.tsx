"use client";

import { useState, useCallback, useEffect } from "react";
import {
  Upload, Trash2, FileText, CheckCircle2, XCircle,
  RefreshCw, Zap, Eye, X, ChevronRight, File, Folder, Clock, Ban,
  History, UploadCloud, Search,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  fetchSkills, uploadSkill, deleteSkill, fetchSkillContent,
  fetchSkillVersions, uploadSkillVersion, fetchSkillVersionContent,
} from "@/lib/api";
import { Button } from "@/components/ui/Button";
import type { Skill, SkillVersion } from "@/types/agent";

type Tab = "upload" | "manage";

const SKILL_EXTS = ["txt", "md", "csv", "zip", "pdf", "docx"] as const;
const SKILL_ACCEPT = SKILL_EXTS.map((e) => `.${e}`).join(",");

// ── ZIP content parsing ───────────────────────────────────────────────────────

interface ZipFile { name: string; content: string }

function parseZipSections(raw: string): ZipFile[] | null {
  // Matches the <<< filename >>> header written by extractZipContent.
  const sections = raw.split(/\n?<<< (.+?) >>>\n/);
  if (sections.length < 3) return null; // no markers → old upload or plain text
  const files: ZipFile[] = [];
  for (let i = 1; i < sections.length; i += 2) {
    files.push({ name: sections[i]!, content: sections[i + 1]?.trim() ?? "" });
  }
  return files.length ? files : null;
}

// ── File tree builder ─────────────────────────────────────────────────────────

interface TreeEntry {
  kind:  "folder" | "file";
  label: string;
  path:  string;
  depth: number;
}

function buildFileTree(files: ZipFile[]): TreeEntry[] {
  const result: TreeEntry[] = [];
  const seenFolders = new Set<string>();
  for (const file of files) {
    const parts = file.name.replace(/\\/g, "/").split("/");
    for (let i = 0; i < parts.length - 1; i++) {
      const folderPath = parts.slice(0, i + 1).join("/");
      if (!seenFolders.has(folderPath)) {
        seenFolders.add(folderPath);
        result.push({ kind: "folder", label: parts[i]!, path: folderPath, depth: i });
      }
    }
    result.push({ kind: "file", label: parts[parts.length - 1]!, path: file.name, depth: parts.length - 1 });
  }
  return result;
}

// ── Preview body pieces ───────────────────────────────────────────────────────

const preCls = "text-[11px] leading-relaxed whitespace-pre-wrap break-words font-mono text-[--color-fg]";
const indent = (depth: number) => ({ paddingLeft: `${8 + depth * 12}px` });

function FileTreeRow({ entry, active, onSelect }: Readonly<{
  entry: TreeEntry; active: boolean; onSelect: (path: string) => void;
}>) {
  if (entry.kind === "folder") {
    return (
      <div
        className="flex items-center gap-1.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-[--color-muted] select-none"
        style={indent(entry.depth)}
      >
        <Folder className="h-3 w-3 shrink-0" />
        <span className="truncate" title={entry.label}>{entry.label}</span>
      </div>
    );
  }
  return (
    <button
      onClick={() => onSelect(entry.path)}
      className={cn(
        "flex w-full items-center gap-2 py-1.5 pr-3 text-left text-xs transition-colors",
        active
          ? "bg-[--color-surface-raised] font-medium"
          : "hover:bg-[--color-surface-raised] text-[--color-muted]",
      )}
      style={indent(entry.depth)}
    >
      <File className="h-3 w-3 shrink-0" />
      <span className="truncate" title={entry.path}>{entry.label}</span>
      {active && <ChevronRight className="ml-auto h-3 w-3 shrink-0" />}
    </button>
  );
}

function ZipFileContent({ content }: Readonly<{ content: string | null }>) {
  if (content === null) {
    return <p className="text-sm text-[--color-muted]">Select a file to preview.</p>;
  }
  return (
    <pre className={preCls}>
      {content || <span className="text-[--color-muted] italic">(empty file)</span>}
    </pre>
  );
}

/** ZIP: sidebar file tree + content pane. */
function ZipPreview({ files, activeFile, activeContent, onSelectFile }: Readonly<{
  files: ZipFile[]; activeFile: string | null; activeContent: string | null; onSelectFile: (path: string) => void;
}>) {
  return (
    <div className="flex flex-1 overflow-hidden">
      <div className="w-52 shrink-0 overflow-y-auto border-r border-[--color-border] py-2">
        <p className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-wide text-[--color-muted]">
          Files ({files.length})
        </p>
        {buildFileTree(files).map((entry) => (
          <FileTreeRow
            key={`${entry.kind}:${entry.path}`}
            entry={entry}
            active={activeFile === entry.path}
            onSelect={onSelectFile}
          />
        ))}
      </div>
      <div className="flex-1 overflow-y-auto p-4">
        <ZipFileContent content={activeContent} />
      </div>
    </div>
  );
}

/** Plain text / old ZIP (no section markers). */
function PlainPreview({ content }: Readonly<{ content: string | null }>) {
  return (
    <div className="flex-1 overflow-y-auto p-4">
      <pre className={preCls}>
        {content || <span className="text-[--color-muted] italic">(empty)</span>}
      </pre>
    </div>
  );
}

function PreviewBody({ loading, content, zipFiles, activeFile, activeContent, onSelectFile }: Readonly<{
  loading: boolean;
  content: string | null;
  zipFiles: ZipFile[] | null;
  activeFile: string | null;
  activeContent: string | null;
  onSelectFile: (path: string) => void;
}>) {
  if (loading) {
    return (
      <div className="flex flex-1 items-center justify-center py-16 text-[--color-muted]">
        <RefreshCw className="h-4 w-4 animate-spin mr-2" />
        <span className="text-sm">Loading…</span>
      </div>
    );
  }
  if (zipFiles) {
    return <ZipPreview files={zipFiles} activeFile={activeFile} activeContent={activeContent} onSelectFile={onSelectFile} />;
  }
  return <PlainPreview content={content} />;
}

// ── Preview modal ─────────────────────────────────────────────────────────────

function PreviewModal({
  skill, versionNumber, onClose,
}: { skill: Skill; versionNumber?: number; onClose: () => void }) {
  const [content,     setContent]     = useState<string | null>(null);
  const [loading,     setLoading]     = useState(true);
  const [activeFile,  setActiveFile]  = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    const fetcher = versionNumber != null
      ? fetchSkillVersionContent(skill.id, versionNumber)
      : fetchSkillContent(skill.id);
    fetcher.then(c => {
      setContent(c);
      setLoading(false);
    });
  }, [skill.id, versionNumber]);

  // Detect zip-flattened content by its markers rather than skill.fileType, since
  // skill.fileType reflects the *latest* version and may not match an older one being viewed.
  const zipFiles = content ? parseZipSections(content) : null;

  useEffect(() => {
    if (zipFiles?.length) setActiveFile(zipFiles[0]!.name);
  }, [content]); // eslint-disable-line react-hooks/exhaustive-deps

  const activeContent = zipFiles?.find(f => f.name === activeFile)?.content ?? null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="flex w-full max-w-3xl flex-col rounded-xl border border-[--color-border] bg-white dark:bg-zinc-900 shadow-2xl"
           style={{ maxHeight: "80vh" }}>

        {/* Header */}
        <div className="flex items-center gap-3 border-b border-[--color-border] px-5 py-3 shrink-0">
          <Zap className="h-4 w-4 text-amber-500" />
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-1.5">
              <p className="truncate text-sm font-semibold">{skill.name}</p>
              {versionNumber != null && (
                <span className="shrink-0 rounded bg-[--color-surface-raised] px-1.5 py-0.5 text-[10px] font-mono font-semibold">
                  v{versionNumber}
                </span>
              )}
            </div>
            <p className="text-[10px] text-[--color-muted]">
              {skill.fileName} · {skill.fileType.toUpperCase()}
            </p>
          </div>
          <button onClick={onClose} className="text-[--color-muted] hover:text-[--color-fg]">
            <X className="h-4 w-4" />
          </button>
        </div>

        <PreviewBody
          loading={loading}
          content={content}
          zipFiles={zipFiles}
          activeFile={activeFile}
          activeContent={activeContent}
          onSelectFile={setActiveFile}
        />
      </div>
    </div>
  );
}

// ── Version history modal ──────────────────────────────────────────────────────

function VersionHistoryModal({ skill, onClose }: { skill: Skill; onClose: () => void }) {
  const [versions, setVersions] = useState<SkillVersion[]>([]);
  const [loading,  setLoading]  = useState(true);
  const [viewing,  setViewing]  = useState<number | null>(null);
  const [uploading, setUploading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setVersions(await fetchSkillVersions(skill.id));
    } finally {
      setLoading(false);
    }
  }, [skill.id]);

  useEffect(() => { load(); }, [load]);

  async function handleNewVersion(file: File) {
    setUploading(true);
    try {
      await uploadSkillVersion(skill.id, file);
      await load();
    } finally {
      setUploading(false);
    }
  }

  return (
    <>
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
        <div className="flex w-full max-w-lg flex-col rounded-xl border border-[--color-border] bg-white dark:bg-zinc-900 shadow-2xl"
             style={{ maxHeight: "80vh" }}>

          {/* Header */}
          <div className="flex items-center gap-3 border-b border-[--color-border] px-5 py-3 shrink-0">
            <History className="h-4 w-4 text-[--color-muted]" />
            <p className="flex-1 min-w-0 truncate text-sm font-semibold">{skill.name} — Version history</p>
            <button onClick={onClose} className="text-[--color-muted] hover:text-[--color-fg]">
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* Upload new version */}
          <div className="border-b border-[--color-border] px-5 py-3 shrink-0">
            <label className={cn(
              "flex cursor-pointer items-center justify-center gap-2 rounded-md border border-dashed border-[--color-border] px-3 py-2 text-xs font-medium transition-colors hover:bg-[--color-border]/40",
              uploading && "pointer-events-none opacity-60",
            )}>
              {uploading ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <UploadCloud className="h-3.5 w-3.5" />}
              {uploading ? "Uploading…" : "Upload new version"}
              <input
                type="file"
                accept={SKILL_ACCEPT}
                className="sr-only"
                disabled={uploading}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (file) handleNewVersion(file);
                }}
              />
            </label>
          </div>

          {/* Versions list */}
          <div className="flex-1 overflow-y-auto p-2">
            {loading && (
              <div className="flex items-center justify-center py-10 text-[--color-muted]">
                <RefreshCw className="h-4 w-4 animate-spin" />
              </div>
            )}
            {!loading && versions.length === 0 && (
              <p className="py-10 text-center text-sm text-[--color-muted]">No versions yet.</p>
            )}
            {!loading && versions.length > 0 && (
              <div className="space-y-1.5">
                {versions.map((v) => (
                  <div key={v.id} className="flex items-center gap-3 rounded-md border border-[--color-border] px-3 py-2">
                    <span className="shrink-0 rounded bg-[--color-surface-raised] px-1.5 py-0.5 text-[10px] font-mono font-semibold">
                      v{v.versionNumber}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <p className="truncate text-xs font-medium">{v.fileName}</p>
                        {v.status === "PENDING" && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-yellow-100 px-1.5 py-0.5 text-[9px] font-semibold text-yellow-700 dark:bg-yellow-900/40 dark:text-yellow-400">
                            <Clock className="h-2 w-2" />Pending
                          </span>
                        )}
                        {v.status === "REJECTED" && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-red-100 px-1.5 py-0.5 text-[9px] font-semibold text-red-700 dark:bg-red-900/40 dark:text-red-400">
                            <Ban className="h-2 w-2" />Rejected
                          </span>
                        )}
                      </div>
                      <p className="text-[10px] text-[--color-muted]">
                        {v.createdByEmail ?? "unknown"} · {new Date(v.createdAt).toLocaleString()}
                      </p>
                    </div>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="h-7 w-7 shrink-0 text-[--color-muted] hover:text-[--color-fg]"
                      onClick={() => setViewing(v.versionNumber)}
                      title="View content"
                    >
                      <Eye className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {viewing != null && (
        <PreviewModal skill={skill} versionNumber={viewing} onClose={() => setViewing(null)} />
      )}
    </>
  );
}

// ── Upload panel ──────────────────────────────────────────────────────────────

interface UploadEntry {
  file: File;
  name: string;
  status: "pending" | "uploading" | "done" | "error";
  error?: string;
}

function UploadPanel({ onUploaded }: { onUploaded: () => void }) {
  const [entries, setEntries] = useState<UploadEntry[]>([]);
  const [dragging, setDragging] = useState(false);

  const addFiles = useCallback((incoming: FileList | File[]) => {
    const accepted = Array.from(incoming).filter((f) => {
      const ext = f.name.split(".").pop()?.toLowerCase();
      return (SKILL_EXTS as readonly string[]).includes(ext ?? "");
    });
    setEntries((prev) => [
      ...prev,
      ...accepted.map((file) => ({
        file,
        name: file.name.replace(/\.[^.]+$/, ""),
        status: "pending" as const,
      })),
    ]);
  }, []);

  const onDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setDragging(false);
      if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
    },
    [addFiles],
  );

  async function uploadAll() {
    const pending = entries.filter((e) => e.status === "pending");
    for (const entry of pending) {
      setEntries((prev) =>
        prev.map((e) => (e.file === entry.file ? { ...e, status: "uploading" } : e))
      );
      try {
        await uploadSkill(entry.file, entry.name || undefined);
        setEntries((prev) =>
          prev.map((e) => (e.file === entry.file ? { ...e, status: "done" } : e))
        );
        onUploaded();
      } catch (err) {
        setEntries((prev) =>
          prev.map((e) =>
            e.file === entry.file
              ? { ...e, status: "error", error: (err as Error).message }
              : e
          )
        );
      }
    }
  }

  const hasPending = entries.some((e) => e.status === "pending");

  return (
    <div className="space-y-4">
      <div
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        className={cn(
          "flex flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed px-6 py-10 text-center transition-colors",
          dragging
            ? "border-black bg-black/5 dark:border-white dark:bg-white/5"
            : "border-[--color-border] hover:border-[--color-muted]",
        )}
      >
        <Upload className="h-8 w-8 text-[--color-muted]" />
        <p className="text-sm font-medium">Drop skill files here</p>
        <p className="text-xs text-[--color-muted]">.txt, .md, .csv, .zip, .pdf, .docx supported</p>
        <label className="mt-2 cursor-pointer rounded-md border border-[--color-border] px-3 py-1.5 text-xs font-medium hover:bg-[--color-border]/40 transition-colors">
          Browse files
          <input
            type="file"
            accept={SKILL_ACCEPT}
            multiple
            className="sr-only"
            onChange={(e) => e.target.files && addFiles(e.target.files)}
          />
        </label>
      </div>

      {entries.length > 0 && (
        <div className="space-y-2">
          {entries.map((entry, i) => (
            <div key={i} className="flex items-center gap-3 rounded-md border border-[--color-border] px-3 py-2">
              <FileText className="h-4 w-4 shrink-0 text-[--color-muted]" />
              <div className="min-w-0 flex-1">
                <input
                  value={entry.name}
                  onChange={(ev) =>
                    setEntries((prev) =>
                      prev.map((e, j) => (j === i ? { ...e, name: ev.target.value } : e))
                    )
                  }
                  disabled={entry.status !== "pending"}
                  placeholder="Skill name"
                  className="w-full bg-transparent text-xs font-medium focus:outline-none disabled:opacity-60"
                />
                <p className="text-[10px] text-[--color-muted]">{entry.file.name}</p>
              </div>
              <div className="shrink-0">
                {entry.status === "pending"   && <span className="text-[10px] text-[--color-muted]">Pending</span>}
                {entry.status === "uploading" && <RefreshCw className="h-3.5 w-3.5 animate-spin text-[--color-muted]" />}
                {entry.status === "done"      && <CheckCircle2 className="h-3.5 w-3.5 text-green-500" />}
                {entry.status === "error"     && <XCircle className="h-3.5 w-3.5 text-red-500" />}
              </div>
              {entry.status === "pending" && (
                <button
                  onClick={() => setEntries((prev) => prev.filter((_, j) => j !== i))}
                  className="shrink-0 text-[--color-muted] hover:text-red-500"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          ))}

          {hasPending && (
            <Button size="sm" onClick={uploadAll} className="w-full">
              Upload all
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

// ── Manage panel ──────────────────────────────────────────────────────────────

function ManagePanel({
  skills,
  loading,
  onRefresh,
}: {
  skills: Skill[];
  loading: boolean;
  onRefresh: () => void;
}) {
  const [previewing, setPreviewing] = useState<Skill | null>(null);
  const [historyFor, setHistoryFor] = useState<Skill | null>(null);
  const [search, setSearch] = useState("");

  async function handleDelete(id: string) {
    await deleteSkill(id);
    onRefresh();
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12 text-[--color-muted]">
        <RefreshCw className="h-4 w-4 animate-spin" />
      </div>
    );
  }

  if (skills.length === 0) {
    return (
      <p className="py-12 text-center text-sm text-[--color-muted]">
        No skills uploaded yet. Use the Upload tab to add your first skill.
      </p>
    );
  }

  const filtered = skills.filter((s) =>
    s.name.toLowerCase().includes(search.toLowerCase()),
  );

  return (
    <>
      <div className="relative mb-3">
        <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[--color-muted] pointer-events-none" />
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search skills…"
          className="w-full rounded-lg border border-[--color-border] bg-transparent pl-8 pr-3 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-black dark:focus:ring-white"
        />
      </div>

      {filtered.length === 0 && (
        <p className="py-8 text-center text-sm text-[--color-muted]">
          No skills match &ldquo;{search}&rdquo;
        </p>
      )}

      <div className="space-y-2">
        {filtered.map((skill) => (
          <div
            key={skill.id}
            className="flex items-center gap-3 rounded-md border border-[--color-border] px-3 py-2.5"
          >
            <Zap className={cn(
              "h-4 w-4 shrink-0",
              (!skill.status || skill.status === "APPROVED") ? "text-amber-500" : "text-[--color-muted]",
            )} />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <p className="truncate text-sm font-medium">{skill.name}</p>
                {skill.status === "PENDING" && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-yellow-100 px-2 py-0.5 text-[10px] font-semibold text-yellow-700 dark:bg-yellow-900/40 dark:text-yellow-400">
                    <Clock className="h-2.5 w-2.5" />
                    Pending
                  </span>
                )}
                {skill.status === "REJECTED" && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-red-100 px-2 py-0.5 text-[10px] font-semibold text-red-700 dark:bg-red-900/40 dark:text-red-400">
                    <Ban className="h-2.5 w-2.5" />
                    Rejected
                  </span>
                )}
              </div>
              <p className="text-[10px] text-[--color-muted]">
                <span className="rounded bg-[--color-surface-raised] px-1 py-0.5 font-mono font-semibold">
                  v{skill.versionNumber}
                </span>
                {" · "}{skill.fileName} · {skill.fileType.toUpperCase()} ·{" "}
                {new Date(skill.createdAt).toLocaleDateString()}
              </p>
            </div>
            <Button
              size="icon"
              variant="ghost"
              className="h-7 w-7 shrink-0 text-[--color-muted] hover:text-[--color-fg]"
              onClick={() => setHistoryFor(skill)}
              title="Version history"
            >
              <History className="h-3.5 w-3.5" />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              className="h-7 w-7 shrink-0 text-[--color-muted] hover:text-[--color-fg]"
              onClick={() => setPreviewing(skill)}
              title="Preview"
            >
              <Eye className="h-3.5 w-3.5" />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              className="h-7 w-7 shrink-0 text-[--color-muted] hover:text-red-500"
              onClick={() => handleDelete(skill.id)}
              title="Delete skill"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          </div>
        ))}
      </div>

      {previewing && (
        <PreviewModal skill={previewing} onClose={() => setPreviewing(null)} />
      )}
      {historyFor && (
        <VersionHistoryModal
          skill={historyFor}
          onClose={() => { setHistoryFor(null); onRefresh(); }}
        />
      )}
    </>
  );
}

// ── Root component ────────────────────────────────────────────────────────────

export function SkillsManager() {
  const [tab,     setTab]     = useState<Tab>("upload");
  const [skills,  setSkills]  = useState<Skill[]>([]);
  const [loading, setLoading] = useState(true);

  async function loadSkills() {
    setLoading(true);
    try {
      const data = await fetchSkills();
      setSkills(data);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { loadSkills(); }, []);

  const approvedCount = skills.filter(s => !s.status || s.status === "APPROVED").length;

  const tabs: { key: Tab; label: string }[] = [
    { key: "upload", label: "Upload" },
    { key: "manage", label: `Manage (${approvedCount})` },
  ];

  return (
    <div className="mx-auto max-w-2xl px-6 py-8">
      <div className="mb-6">
        <div className="flex items-center gap-2 mb-1">
          <Zap className="h-5 w-5 text-amber-500" />
          <h1 className="text-xl font-semibold">Skills</h1>
        </div>
        <p className="text-sm text-[--color-muted]">
          Upload reusable skill files that agents can leverage. Skills can be text, markdown, CSV, PDF, DOCX, or zip archives containing multiple files.
        </p>
      </div>

      <div className="mb-6 flex gap-1 border-b border-[--color-border]">
        {tabs.map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={cn(
              "border-b-2 px-4 py-2 text-sm font-medium transition-colors",
              tab === t.key
                ? "border-black text-black dark:border-white dark:text-white"
                : "border-transparent text-[--color-muted] hover:text-[--color-fg]",
            )}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === "upload" && (
        <UploadPanel onUploaded={() => { loadSkills(); setTab("manage"); }} />
      )}
      {tab === "manage" && (
        <ManagePanel skills={skills} loading={loading} onRefresh={loadSkills} />
      )}
    </div>
  );
}
