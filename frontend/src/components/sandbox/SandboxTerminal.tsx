"use client";

import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { useSandboxLive, type LiveCommand, type LiveStatus } from "./useSandboxLive";

/** Makes raw terminal output readable as plain text: no escape sequences, and `\r` progress lines collapsed. */
function cleanOutput(raw: string): string {
  return raw
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g, "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.replace(/\r+$/, "").split("\r").pop() ?? "")
    .join("\n");
}

function CommandBlock({ c, showTime }: { c: LiveCommand; showTime: boolean }) {
  const output = cleanOutput(c.output).replace(/\n+$/, "");
  const failed = !c.running && c.exitCode !== 0;
  return (
    <div>
      <div className="flex items-baseline gap-2">
        <span className="shrink-0 select-none text-emerald-400">$</span>
        <span className="min-w-0 flex-1 whitespace-pre-wrap break-words text-gray-100">{c.command}</span>
        <span className="shrink-0 select-none text-[10px] text-gray-500">
          {c.source}{showTime && ` · ${new Date(c.startedAt).toLocaleTimeString()}`}
        </span>
      </div>
      {output && <pre className="whitespace-pre-wrap break-words font-mono text-gray-300">{output}</pre>}
      {c.running && (
        <span className="inline-block h-3 w-1.5 animate-pulse bg-gray-300 align-middle" role="status" aria-label="Running" />
      )}
      {failed && (
        <p className="whitespace-pre-wrap break-words text-red-400">{c.error ?? `exited with code ${c.exitCode}`}</p>
      )}
    </div>
  );
}

export function TerminalView({ commands, status, emptyText, showTime = false, className }: {
  commands: LiveCommand[]; status: LiveStatus; emptyText: string; showTime?: boolean; className?: string;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const running = commands.some((c) => c.running);

  // Follow new output, unless the user has scrolled up to read something.
  useEffect(() => {
    const el = scrollRef.current;
    if (el && following.current) el.scrollTop = el.scrollHeight;
  }, [commands]);

  return (
    <div className="overflow-hidden rounded-md border border-[--color-border] bg-gray-950">
      <div className="flex items-center gap-2 border-b border-gray-800 px-3 py-1.5 text-[10px] font-medium text-gray-400">
        <span className={cn(
          "h-1.5 w-1.5 rounded-full",
          status !== "live" ? "bg-gray-600" : running ? "animate-pulse bg-red-500" : "bg-emerald-500",
        )} />
        {status === "connecting" ? "Connecting…"
          : status === "closed" ? "Live view unavailable"
          : running ? "Live — running a command" : "Live"}
      </div>
      <div
        ref={scrollRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}
        className={cn("space-y-3 overflow-y-auto p-3 font-mono text-xs leading-relaxed", className)}
      >
        {commands.length === 0
          ? <p className="text-gray-500">{emptyText}</p>
          : commands.map((c) => <CommandBlock key={c.execId} c={c} showTime={showTime} />)}
      </div>
    </div>
  );
}

/**
 * Shown in a chat while its answer is being generated: the commands the agent runs in the
 * attached sandbox during this turn. Renders nothing until there is one.
 */
export function ChatSandboxLive({ sandboxId }: { sandboxId: string }) {
  const { commands, status } = useSandboxLive(sandboxId);
  // Commands that had already finished when we first connected belong to earlier turns.
  const [earlier, setEarlier] = useState<Set<string> | null>(null);
  if (earlier === null && status === "live") {
    setEarlier(new Set(commands.filter((c) => !c.running).map((c) => c.execId)));
  }

  const current = commands.filter((c) => c.source === "Chat" && earlier !== null && !earlier.has(c.execId));
  if (current.length === 0) return null;
  return <TerminalView commands={current} status={status} emptyText="" className="max-h-72" />;
}
