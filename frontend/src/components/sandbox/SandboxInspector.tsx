"use client";

import { SandboxFiles } from "./SandboxFiles";
import { TerminalView } from "./SandboxTerminal";
import { useSandboxLive } from "./useSandboxLive";

/** Expanded part of a sandbox card: what agents are running in it, and its files. */
export function SandboxInspector({ sandboxId, running }: { sandboxId: string; running: boolean }) {
  const { commands, status } = useSandboxLive(sandboxId);
  const finished = commands.filter((c) => !c.running);

  return (
    <div className="mt-3 space-y-4 border-t border-[--color-border] pt-3">
      <section>
        <h3 className="mb-1.5 text-xs font-medium text-[--color-muted]">Agent activity (last hour)</h3>
        <TerminalView
          commands={commands}
          status={status}
          showTime
          className="max-h-80 min-h-24"
          emptyText="Nothing has run recently. Commands appear here as an agent runs them from a chat or workflow using this sandbox."
        />
      </section>
      <section>
        <h3 className="mb-1.5 text-xs font-medium text-[--color-muted]">Files</h3>
        {running
          ? <SandboxFiles sandboxId={sandboxId} refreshKey={finished.at(-1)?.execId ?? ""} />
          : <p className="text-xs text-[--color-muted]">Start the sandbox to browse its files.</p>}
      </section>
    </div>
  );
}
