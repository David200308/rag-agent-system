package com.agentsystem.travel.controller;

import com.agentsystem.travel.TravelAccessService;
import com.agentsystem.travel.TravelInnerClient;
import com.agentsystem.user.entity.User;
import com.agentsystem.user.service.UserAccountService;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.servlet.http.HttpServletRequest;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.client.RestClientException;

import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;

/**
 * Sharing a trip with other registered users. Only the owner manages shares; a grantee can
 * list what's shared with them and remove a trip from that list ("leave").
 *
 * <p>Each share has a permission (READ, or WRITE = read + edit) and section switches.
 * Basic info (Detail + Transport) is always included; Expense, Memories and Files are
 * opt-in. Enforcement lives in {@link TravelAccessService}.
 */
@Slf4j
@RestController
@RequestMapping("/api/v1/travel")
@RequiredArgsConstructor
@Tag(name = "Travel sharing", description = "Share trips with other users (owner-managed)")
public class TravelShareController {

    private static final String ERROR = "error";

    private final TravelInnerClient   client;
    private final TravelAccessService access;
    private final UserAccountService  users;

    @GetMapping("/shared")
    @Operation(summary = "Trips other users have shared with me")
    public ResponseEntity<?> sharedWithMe(HttpServletRequest req) {
        String me = uuid(req);
        if (me == null) return ResponseEntity.status(401).build();
        try {
            return ResponseEntity.ok(client.sharedWith(me));
        } catch (RestClientException e) {
            return unavailable(e);
        }
    }

    @DeleteMapping("/{tripId}/membership")
    @Operation(summary = "Remove a trip someone shared with me from my list")
    public ResponseEntity<?> leave(@PathVariable String tripId, HttpServletRequest req) {
        String me = uuid(req);
        if (me == null) return ResponseEntity.status(401).build();
        try {
            client.leave(tripId, me);
            access.evict(tripId);
            return ResponseEntity.noContent().build();
        } catch (IllegalArgumentException | SecurityException e) {
            return ResponseEntity.notFound().build();
        } catch (RestClientException e) {
            return unavailable(e);
        }
    }

    @GetMapping("/{tripId}/shares")
    @Operation(summary = "Who this trip is shared with (owner only)")
    public ResponseEntity<?> list(@PathVariable String tripId, HttpServletRequest req) {
        String me = uuid(req);
        if (me == null) return ResponseEntity.status(401).build();
        try {
            return ResponseEntity.ok(client.listShares(tripId, me));
        } catch (IllegalArgumentException | SecurityException e) {
            return ResponseEntity.notFound().build();
        } catch (RestClientException e) {
            return unavailable(e);
        }
    }

    @PostMapping("/{tripId}/shares")
    @Operation(summary = "Share this trip with a registered user (or update their access)")
    public ResponseEntity<?> share(@PathVariable String tripId, @RequestBody Map<String, Object> body,
                                   HttpServletRequest req) {
        String me = uuid(req);
        if (me == null) return ResponseEntity.status(401).build();

        String email = body.get("email") instanceof String s ? s.trim().toLowerCase(Locale.ROOT) : "";
        if (email.isEmpty() || email.length() > 255 || email.indexOf('@') < 1) return bad("Enter a valid email address");
        String permission = permission(body.get("permission"));
        if (permission == null) return bad("Permission must be READ or WRITE");

        Optional<User> grantee = users.findActiveUser(email);
        if (grantee.isEmpty()) {
            return ResponseEntity.status(404).body(Map.of(ERROR, "No user is registered with that email"));
        }
        if (me.equals(grantee.get().getUuid())) return bad("You can't share a trip with yourself");

        Map<String, Object> out = new HashMap<>();
        out.put("granteeUuid", grantee.get().getUuid());
        out.put("granteeEmail", email);
        out.put("ownerEmail", req.getAttribute("authenticatedEmail"));
        out.put("permission", permission);
        out.put("expense", flag(body, "expense"));
        out.put("memories", flag(body, "memories"));
        out.put("files", flag(body, "files"));
        try {
            TravelInnerClient.TripShare saved = client.upsertShare(tripId, me, out);
            access.evict(tripId);
            return ResponseEntity.ok(saved);
        } catch (IllegalArgumentException | SecurityException e) {
            return ResponseEntity.notFound().build();
        } catch (IllegalStateException e) {
            return ResponseEntity.status(409).body(Map.of(ERROR, "Could not share — this trip may already have the maximum of 20 people"));
        } catch (RestClientException e) {
            return unavailable(e);
        }
    }

    @PatchMapping("/{tripId}/shares/{shareId}")
    @Operation(summary = "Change a share's permission or sections")
    public ResponseEntity<?> update(@PathVariable String tripId, @PathVariable String shareId,
                                    @RequestBody Map<String, Object> body, HttpServletRequest req) {
        String me = uuid(req);
        if (me == null) return ResponseEntity.status(401).build();
        Map<String, Object> patch = new HashMap<>();
        if (body.containsKey("permission")) {
            String p = permission(body.get("permission"));
            if (p == null) return bad("Permission must be READ or WRITE");
            patch.put("permission", p);
        }
        for (String k : new String[]{"expense", "memories", "files"}) {
            if (body.containsKey(k)) patch.put(k, flag(body, k));
        }
        if (patch.isEmpty()) return bad("Nothing to update");
        try {
            TravelInnerClient.TripShare saved = client.updateShare(tripId, shareId, me, patch);
            access.evict(tripId);
            return ResponseEntity.ok(saved);
        } catch (IllegalArgumentException | SecurityException e) {
            return ResponseEntity.notFound().build();
        } catch (IllegalStateException e) {
            return bad("Invalid update");
        } catch (RestClientException e) {
            return unavailable(e);
        }
    }

    @DeleteMapping("/{tripId}/shares/{shareId}")
    @Operation(summary = "Stop sharing this trip with someone")
    public ResponseEntity<?> unshare(@PathVariable String tripId, @PathVariable String shareId,
                                     HttpServletRequest req) {
        String me = uuid(req);
        if (me == null) return ResponseEntity.status(401).build();
        try {
            client.deleteShare(tripId, shareId, me);
            access.evict(tripId);
            return ResponseEntity.noContent().build();
        } catch (IllegalArgumentException | SecurityException e) {
            return ResponseEntity.notFound().build();
        } catch (RestClientException e) {
            return unavailable(e);
        }
    }

    // ── helpers ──────────────────────────────────────────────────────────────

    static String permission(Object raw) {
        if (raw == null) return "READ";
        String p = raw.toString().trim().toUpperCase(Locale.ROOT);
        return p.equals("READ") || p.equals("WRITE") ? p : null;
    }

    private static boolean flag(Map<String, Object> body, String key) {
        return Boolean.TRUE.equals(body.get(key));
    }

    private static String uuid(HttpServletRequest req) {
        return (String) req.getAttribute("authenticatedUserUuid");
    }

    private static ResponseEntity<Map<String, String>> bad(String msg) {
        return ResponseEntity.badRequest().body(Map.of(ERROR, msg));
    }

    private static ResponseEntity<?> unavailable(RestClientException e) {
        log.warn("[TravelShareController] travel service unavailable: {}", e.getMessage());
        return ResponseEntity.status(503).body(Map.of(ERROR, "Travel service unavailable"));
    }
}
