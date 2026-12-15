package com.agentsystem.sandbox.controller;

import com.agentsystem.org.OrgContext;
import com.agentsystem.sandbox.entity.PersistentSandbox;
import com.agentsystem.sandbox.service.PersistentSandboxService;
import com.agentsystem.sandbox.service.SandboxLiveService;
import com.agentsystem.sandbox.service.SandboxService.SandboxFileException;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.servlet.http.HttpServletRequest;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;

/**
 * REST API for user-managed, permanent sandboxes (Sandbox Management page).
 * Every sandbox here is owned by exactly one user — only that user can launch,
 * stop, restart, clear or remove it.
 */
@RestController
@RequestMapping("/api/v1/sandboxes")
@RequiredArgsConstructor
@Tag(name = "Sandbox Management", description = "Permanent, user-owned sandbox lifecycle endpoints")
public class PersistentSandboxController {

    private final PersistentSandboxService sandboxService;
    private final SandboxLiveService       liveService;

    @GetMapping
    @Operation(summary = "List the caller's persistent sandboxes")
    public ResponseEntity<List<PersistentSandbox>> list(HttpServletRequest req) {
        return ResponseEntity.ok(sandboxService.list(OrgContext.from(req).userUuid()));
    }

    @GetMapping("/quota")
    @Operation(summary = "Caller's persistent sandbox quota usage")
    public ResponseEntity<PersistentSandboxService.Quota> quota(HttpServletRequest req) {
        return ResponseEntity.ok(sandboxService.quota(OrgContext.from(req).userUuid()));
    }

    @PostMapping
    @Operation(summary = "Launch a new persistent sandbox")
    public ResponseEntity<?> create(@RequestBody Map<String, Object> body, HttpServletRequest req) {
        String name = (String) body.get("name");
        boolean network = Boolean.TRUE.equals(body.get("network"));
        try {
            return ResponseEntity.ok(sandboxService.create(OrgContext.from(req).userUuid(), name, network));
        } catch (IllegalStateException e) {
            return ResponseEntity.status(409).body(Map.of("error", e.getMessage()));
        }
    }

    @PostMapping("/{id}/stop")
    @Operation(summary = "Stop (docker-stop) a running sandbox")
    public ResponseEntity<?> stop(@PathVariable String id, HttpServletRequest req) {
        return guarded(() -> sandboxService.stop(id, OrgContext.from(req).userUuid()));
    }

    @PostMapping("/{id}/restart")
    @Operation(summary = "Restart a sandbox's container")
    public ResponseEntity<?> restart(@PathVariable String id, HttpServletRequest req) {
        return guarded(() -> sandboxService.restart(id, OrgContext.from(req).userUuid()));
    }

    @PostMapping("/{id}/clear")
    @Operation(summary = "Wipe the sandbox's /workspace (must be running)")
    public ResponseEntity<?> clear(@PathVariable String id, HttpServletRequest req) {
        return guarded(() -> {
            sandboxService.clear(id, OrgContext.from(req).userUuid());
            return null;
        });
    }

    @DeleteMapping("/{id}")
    @Operation(summary = "Destroy the sandbox and remove it (detaches from any workflow)")
    public ResponseEntity<?> remove(@PathVariable String id, HttpServletRequest req) {
        return guarded(() -> {
            sandboxService.remove(id, OrgContext.from(req).userUuid());
            return null;
        });
    }

    // ── Live view ─────────────────────────────────────────────────────────────

    @GetMapping(value = "/{id}/live", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    @Operation(summary = "SSE stream of the commands agents run in the sandbox, with their output as it is produced")
    public ResponseEntity<SseEmitter> live(@PathVariable String id, HttpServletRequest req) {
        String userUuid = OrgContext.from(req).userUuid();
        try {
            // Looked up on another thread on purpose: open-in-view binds a JPA session to this
            // request until the stream ends, so a query here would hold a pooled DB connection
            // for as long as someone is watching.
            CompletableFuture.supplyAsync(() -> sandboxService.get(id, userUuid), Thread::startVirtualThread).join();
        } catch (CompletionException e) {
            if (e.getCause() instanceof SecurityException)        return ResponseEntity.status(403).build();
            if (e.getCause() instanceof IllegalArgumentException) return ResponseEntity.notFound().build();
            throw e;
        }
        return ResponseEntity.ok(liveService.subscribe(id));
    }

    // ── File browser (read-only) ──────────────────────────────────────────────

    @GetMapping("/{id}/files")
    @Operation(summary = "List a directory in the sandbox (must be running)")
    public ResponseEntity<?> files(@PathVariable String id,
                                   @RequestParam(defaultValue = "/workspace") String path,
                                   HttpServletRequest req) {
        return guarded(() -> sandboxService.listDirectory(id, OrgContext.from(req).userUuid(), path));
    }

    @GetMapping("/{id}/files/content")
    @Operation(summary = "Raw bytes of a file in the sandbox; always served as an opaque download")
    public ResponseEntity<?> fileContent(@PathVariable String id, @RequestParam String path,
                                         HttpServletRequest req) {
        ResponseEntity<?> res = guarded(() -> sandboxService.readFile(id, OrgContext.from(req).userUuid(), path));
        if (!res.getStatusCode().is2xxSuccessful()) return res;
        return ResponseEntity.ok()
                .contentType(MediaType.APPLICATION_OCTET_STREAM)
                .header(HttpHeaders.CONTENT_DISPOSITION, "attachment")
                .header("X-Content-Type-Options", "nosniff")
                .header(HttpHeaders.CACHE_CONTROL, "private, no-store")
                .body(res.getBody());
    }

    private ResponseEntity<?> guarded(java.util.function.Supplier<?> action) {
        try {
            Object result = action.get();
            return result != null ? ResponseEntity.ok(result) : ResponseEntity.noContent().build();
        } catch (SandboxFileException e) {
            int status = switch (e.reason()) {
                case INVALID_PATH, WRONG_TYPE -> 400;
                case DENIED                   -> 403;
                case NOT_FOUND                -> 404;
                case TOO_LARGE                -> 413;
                case UNAVAILABLE              -> 503;
            };
            return ResponseEntity.status(status).body(Map.of("error", e.getMessage()));
        } catch (SecurityException e) {
            return ResponseEntity.status(403).body(Map.of("error", e.getMessage()));
        } catch (IllegalArgumentException e) {
            return ResponseEntity.status(404).body(Map.of("error", e.getMessage()));
        } catch (IllegalStateException e) {
            return ResponseEntity.status(409).body(Map.of("error", e.getMessage()));
        }
    }
}
