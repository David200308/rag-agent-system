"use client";

import { useEffect, useReducer, useState } from "react";
import type { SandboxLiveEvent } from "@/types/agent";

export interface LiveCommand {
  execId: string;
  source: string;
  command: string;
  startedAt: number;
  output: string;
  running: boolean;
  exitCode: number | null;
  error: string | null;
}

export type LiveStatus = "connecting" | "live" | "closed";

const MAX_COMMANDS = 100;

function apply(commands: LiveCommand[], e: SandboxLiveEvent): LiveCommand[] {
  if (e.type === "START") {
    return [...commands, {
      execId: e.execId, source: e.source ?? "", command: e.command ?? "", startedAt: e.at,
      output: "", running: true, exitCode: null, error: null,
    }].slice(-MAX_COMMANDS);
  }
  // Events of a command whose START has already aged out of the history are ignored.
  return commands.map((c) => {
    if (c.execId !== e.execId) return c;
    return e.type === "OUTPUT"
      ? { ...c, output: c.output + (e.data ?? "") }
      : { ...c, running: false, exitCode: e.exitCode ?? null, error: e.error ?? null };
  });
}

type Action =
  | { type: "reset" }
  | { type: "snapshot"; events: SandboxLiveEvent[] }
  | { type: "activity"; event: SandboxLiveEvent };

function reducer(state: LiveCommand[], action: Action): LiveCommand[] {
  switch (action.type) {
    case "reset":    return [];
    // Sent on every (re)connect and complete on its own, so it replaces rather than merges.
    case "snapshot": return action.events.reduce<LiveCommand[]>((commands, event) => apply(commands, event), []);
    case "activity": return apply(state, action.event);
  }
}

/** Commands agents are running / recently ran in a sandbox, updated live. */
export function useSandboxLive(sandboxId: string): { commands: LiveCommand[]; status: LiveStatus } {
  const [commands, dispatch] = useReducer(reducer, []);
  const [status, setStatus] = useState<LiveStatus>("connecting");

  useEffect(() => {
    const es = new EventSource(`/api/sandboxes/${encodeURIComponent(sandboxId)}/live`);
    es.addEventListener("snapshot", (e) => {
      dispatch({ type: "snapshot", events: JSON.parse(e.data as string) as SandboxLiveEvent[] });
      setStatus("live");
    });
    es.addEventListener("activity", (e) => {
      dispatch({ type: "activity", event: JSON.parse(e.data as string) as SandboxLiveEvent });
    });
    // The browser retries dropped connections itself; CLOSED means it was refused.
    es.onerror = () => setStatus(es.readyState === EventSource.CLOSED ? "closed" : "connecting");
    return () => {
      es.close();
      dispatch({ type: "reset" });
      setStatus("connecting");
    };
  }, [sandboxId]);

  return { commands, status };
}
