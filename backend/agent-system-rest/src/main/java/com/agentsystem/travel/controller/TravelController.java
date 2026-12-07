package com.agentsystem.travel.controller;

import com.agentsystem.storage.StorageClient;
import com.agentsystem.travel.TravelAccessService;
import com.agentsystem.travel.TravelAccessService.Section;
import com.agentsystem.travel.TravelInnerClient;
import com.agentsystem.travel.TravelInnerClient.TripAccess;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.servlet.http.HttpServletRequest;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Thin proxy over travel-inner's internal API. Resolves ownerUuid (from the JWT, via
 * AuthFilter's request attribute) locally, then forwards to {@link TravelInnerClient}.
 * Reads/edits of a trip shared with the caller go through {@link TravelAccessService}.
 */
@Slf4j
@RestController
@RequestMapping("/api/v1/travel")
@RequiredArgsConstructor
@Tag(name = "Travel", description = "Travel records management")
public class TravelController {

    /** Fields a WRITE grantee may change: basic info (detail + transport). */
    static final Set<String> GRANTEE_BASIC_FIELDS = Set.of("title", "startDate", "endDate", "notes", "stops");

    private final TravelInnerClient   client;
    private final StorageClient       storage;
    private final TravelAccessService access;

    @GetMapping
    public ResponseEntity<List<Object>> list(HttpServletRequest req) {
        return ResponseEntity.ok(client.list(ownerUuid(req)));
    }

    @GetMapping("/{id}/expenses")
    public ResponseEntity<List<Object>> expenses(
            @PathVariable String id, HttpServletRequest req) {
        String actAs = access.actingOwner(id, ownerUuid(req), Section.EXPENSE, false);
        if (actAs == null) return ResponseEntity.notFound().build();
        try {
            return ResponseEntity.ok(client.getExpenses(id, actAs));
        } catch (SecurityException e) {
            return ResponseEntity.status(403).build();
        } catch (IllegalArgumentException e) {
            return ResponseEntity.notFound().build();
        }
    }

    @PostMapping
    public ResponseEntity<Object> create(
            @RequestBody Map<String, Object> body, HttpServletRequest req) {
        return ResponseEntity.status(201).body(client.create(ownerUuid(req), body));
    }

    @PutMapping("/{id}")
    public ResponseEntity<Object> update(
            @PathVariable String id,
            @RequestBody Map<String, Object> body,
            HttpServletRequest req) {
        String caller = ownerUuid(req);
        TripAccess a = access.access(id, caller);
        if (a == null) return ResponseEntity.notFound().build();

        Map<String, Object> patch = body;
        if (!a.isOwner()) {
            if (!a.canWrite()) return ResponseEntity.status(403).build();
            // Grantees edit basic info, plus expenses only when that section is shared.
            // Never allowChat — that's the owner's consent to expose the trip to their chat.
            patch = new HashMap<>();
            for (Map.Entry<String, Object> e : body.entrySet()) {
                if (GRANTEE_BASIC_FIELDS.contains(e.getKey())
                        || (a.expense() && "expenses".equals(e.getKey()))) {
                    patch.put(e.getKey(), e.getValue());
                }
            }
            if (patch.isEmpty()) return ResponseEntity.status(403).build();
        }
        try {
            return ResponseEntity.ok(client.update(id, a.ownerUuid(), patch));
        } catch (SecurityException e) {
            return ResponseEntity.status(403).build();
        }
    }

    @DeleteMapping("/{id}")
    public ResponseEntity<Void> delete(@PathVariable String id, HttpServletRequest req) {
        String owner = ownerUuid(req);
        // Snapshot the trip's stored objects first: travel-inner drops the file/memory rows
        // with the trip, after which we'd no longer know which objects to remove.
        List<String> objectIds = new java.util.ArrayList<>();
        try {
            client.listFiles(id, owner).forEach(f -> objectIds.add(f.objectId()));
        } catch (RuntimeException e) {
            log.debug("[TravelController] no files snapshot for {}: {}", id, e.getMessage());
        }
        try {
            client.listMemories(id, owner).forEach(m -> objectIds.addAll(TravelMemoryController.objectIds(m)));
        } catch (RuntimeException e) {
            log.debug("[TravelController] no memories snapshot for {}: {}", id, e.getMessage());
        }
        try {
            client.delete(id, owner);
            access.evict(id);
            for (String objectId : objectIds) {
                try {
                    storage.deleteObject(objectId, owner);
                } catch (RuntimeException e) {
                    log.warn("[TravelController] could not delete stored object {}: {}", objectId, e.getMessage());
                }
            }
            return ResponseEntity.noContent().build();
        } catch (SecurityException e) {
            return ResponseEntity.status(403).build();
        }
    }

    private String ownerUuid(HttpServletRequest req) {
        String uuid = (String) req.getAttribute("authenticatedUserUuid");
        return uuid != null ? uuid : "anonymous";
    }
}
