package com.agentsystem.sandbox.service;

import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

/**
 * Live view of what the agent is running in a persistent sandbox: every command's start,
 * output (as it is produced) and end, fanned out to whoever is watching that sandbox.
 */
public interface SandboxLiveService {

    /**
     * Same contract as {@link SandboxService#exec(String, String)}, additionally broadcasting
     * the command and its output to the sandbox's viewers while it runs.
     *
     * @param source who is running it, shown to the viewer (e.g. "Chat", "Workflow · Researcher")
     */
    String exec(String sandboxId, String containerId, String source, String command);

    /**
     * Opens an SSE stream: one "snapshot" event (JSON array of recent events), then an
     * "activity" event per new one. The caller must have checked ownership already.
     */
    SseEmitter subscribe(String sandboxId);

    /** Drops the sandbox's recorded activity. */
    void forget(String sandboxId);
}
