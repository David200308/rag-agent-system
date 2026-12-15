package com.agentsystem.sandbox.service;

import java.util.List;
import java.util.function.Consumer;

public interface SandboxService {

    String createSandbox(String runId, Consumer<String> logger);

    String createSandboxWithNetwork(String runId, Consumer<String> logger);

    /**
     * Executes a shell command inside the container.
     *
     * @throws SandboxKilledException if the watchdog terminated this container
     *         due to excessive resource usage — callers should let this propagate
     *         to fail the workflow run.
     */
    String exec(String containerId, String command);

    /** {@link #exec(String, String)} that also reports output while the command is still running. */
    String exec(String containerId, String command, ExecListener listener);

    interface ExecListener {
        ExecListener NONE = new ExecListener() {};

        /** A piece of combined stdout/stderr, as produced. Called from the reader thread. */
        default void onOutput(String chunk) {}

        /** The command completed. Not called if it timed out or could not be started. */
        default void onExit(int code) {}
    }

    /**
     * Lists a directory inside a running container, directories first.
     *
     * @throws SandboxFileException if the path is missing, not a directory or not readable
     */
    DirectoryListing listDirectory(String containerId, String path);

    /**
     * Reads a regular file inside a running container.
     *
     * @throws SandboxFileException if it is missing, not a regular file, not readable, or
     *         larger than {@code maxBytes}
     */
    byte[] readFile(String containerId, String path, int maxBytes);

    enum EntryType { DIRECTORY, FILE, OTHER }

    /** {@code type} is the link's target type when {@code symlink}; size in bytes, time in epoch millis. */
    record FileEntry(String name, EntryType type, boolean symlink, long size, long modifiedAt) {}

    /** {@code truncated} when the directory had more entries than are returned. */
    record DirectoryListing(String path, List<FileEntry> entries, boolean truncated) {}

    class SandboxFileException extends RuntimeException {
        public enum Reason { INVALID_PATH, NOT_FOUND, WRONG_TYPE, DENIED, TOO_LARGE, UNAVAILABLE }

        private final Reason reason;

        public SandboxFileException(Reason reason, String msg) {
            super(msg);
            this.reason = reason;
        }

        public Reason reason() { return reason; }
    }

    /**
     * Writes bytes to a file at the given absolute path inside the container,
     * creating parent directories as needed. No-op if the container is unavailable.
     */
    void writeFile(String containerId, String path, byte[] content);

    /**
     * Wipes /workspace and kills background processes so the container can be
     * reused for a chained task without leaving stale state.
     */
    void recycleSandbox(String containerId);

    /**
     * Stops and removes the container, then releases the concurrency slot.
     * Skips the docker rm if the watchdog already removed it, and skips the slot
     * release if it was already released by {@link #suspend}.
     */
    void destroySandbox(String containerId);

    /**
     * Docker-stops (not removes) the container and releases its concurrency slot so
     * other runs can use it — the container and its /workspace filesystem are kept
     * intact for {@link #resume}. Used when a run is idling for a long time (e.g.
     * waiting on human input) so it doesn't hold a slot or burn resources.
     */
    void suspend(String containerId);

    /**
     * Reverses {@link #suspend}: re-acquires a concurrency slot (blocks if all slots
     * are taken — the same backpressure a fresh sandbox creation would hit) and
     * docker-starts the container again with its prior /workspace state intact.
     */
    void resume(String runId, String containerId);

    /**
     * True while the container still exists on the host (running or stopped); false once
     * the watchdog has killed it or it has otherwise disappeared.
     */
    boolean containerExists(String containerId);

    SandboxStatus status();

    record SandboxStatus(int maxConcurrent, int active, int queued, int queueCapacity) {
        public boolean atCapacity() { return active >= maxConcurrent; }
    }

    class SandboxQueueFullException extends RuntimeException {
        public SandboxQueueFullException(String msg) { super(msg); }
    }

    class SandboxResourceException extends RuntimeException {
        public SandboxResourceException(String msg) { super(msg); }
    }

    class SandboxStartupException extends RuntimeException {
        public SandboxStartupException(String msg) { super(msg); }
    }

    class SandboxKilledException extends RuntimeException {
        public SandboxKilledException(String msg) { super(msg); }
    }
}
