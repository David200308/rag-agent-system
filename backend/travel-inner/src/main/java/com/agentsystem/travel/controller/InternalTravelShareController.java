package com.agentsystem.travel.controller;

import com.agentsystem.travel.config.TravelServiceProperties;
import com.agentsystem.travel.dto.SharedTripDto;
import com.agentsystem.travel.dto.TravelAccessDto;
import com.agentsystem.travel.dto.TravelShareDto;
import com.agentsystem.travel.service.TravelShareService;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.List;
import java.util.Map;
import java.util.function.Supplier;

/**
 * Internal-only trip-sharing API consumed by agent-system-rest. Auth: shared
 * {@code X-Travel-Key}. Not-owned/missing → 404, invalid input or limit → 409.
 */
@RestController
@RequestMapping("/internal/travel")
@RequiredArgsConstructor
public class InternalTravelShareController {

    private final TravelShareService      service;
    private final TravelServiceProperties serviceProperties;

    @GetMapping("/shared-with")
    public ResponseEntity<List<SharedTripDto>> sharedWith(
            @RequestHeader(value = "X-Travel-Key", required = false) String key,
            @RequestParam String userUuid) {
        return handle(key, () -> service.sharedWith(userUuid), 200);
    }

    @GetMapping("/{tripId}/access")
    public ResponseEntity<TravelAccessDto> access(
            @RequestHeader(value = "X-Travel-Key", required = false) String key,
            @PathVariable String tripId, @RequestParam String userUuid) {
        return handle(key, () -> service.access(tripId, userUuid), 200);
    }

    @DeleteMapping("/{tripId}/membership")
    public ResponseEntity<Void> leave(
            @RequestHeader(value = "X-Travel-Key", required = false) String key,
            @PathVariable String tripId, @RequestParam String userUuid) {
        return handle(key, () -> { service.leave(tripId, userUuid); return null; }, 204);
    }

    @GetMapping("/{tripId}/shares")
    public ResponseEntity<List<TravelShareDto>> list(
            @RequestHeader(value = "X-Travel-Key", required = false) String key,
            @PathVariable String tripId, @RequestParam String ownerUuid) {
        return handle(key, () -> service.list(tripId, ownerUuid), 200);
    }

    @PostMapping("/{tripId}/shares")
    public ResponseEntity<TravelShareDto> upsert(
            @RequestHeader(value = "X-Travel-Key", required = false) String key,
            @PathVariable String tripId, @RequestParam String ownerUuid,
            @RequestBody Map<String, Object> body) {
        return handle(key, () -> service.upsert(tripId, ownerUuid, body), 200);
    }

    @PatchMapping("/{tripId}/shares/{shareId}")
    public ResponseEntity<TravelShareDto> update(
            @RequestHeader(value = "X-Travel-Key", required = false) String key,
            @PathVariable String tripId, @PathVariable String shareId, @RequestParam String ownerUuid,
            @RequestBody Map<String, Object> body) {
        return handle(key, () -> service.update(tripId, shareId, ownerUuid, body), 200);
    }

    @DeleteMapping("/{tripId}/shares/{shareId}")
    public ResponseEntity<Void> delete(
            @RequestHeader(value = "X-Travel-Key", required = false) String key,
            @PathVariable String tripId, @PathVariable String shareId, @RequestParam String ownerUuid) {
        return handle(key, () -> { service.delete(tripId, shareId, ownerUuid); return null; }, 204);
    }

    private <T> ResponseEntity<T> handle(String key, Supplier<T> action, int okStatus) {
        if (!validKey(key)) return ResponseEntity.status(401).build();
        try {
            T body = action.get();
            return okStatus == 204 ? ResponseEntity.noContent().build() : ResponseEntity.status(okStatus).body(body);
        } catch (IllegalArgumentException e) {
            return ResponseEntity.notFound().build();
        } catch (IllegalStateException e) {
            return ResponseEntity.status(409).build();
        }
    }

    private boolean validKey(String key) {
        String expected = serviceProperties.serviceKey();
        return key != null && expected != null && !expected.isBlank()
                && MessageDigest.isEqual(key.getBytes(StandardCharsets.UTF_8),
                                         expected.getBytes(StandardCharsets.UTF_8));
    }
}
