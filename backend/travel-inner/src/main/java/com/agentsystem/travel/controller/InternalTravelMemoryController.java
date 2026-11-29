package com.agentsystem.travel.controller;

import com.agentsystem.travel.config.TravelServiceProperties;
import com.agentsystem.travel.dto.TravelMemoryDto;
import com.agentsystem.travel.service.TravelMemoryService;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.List;
import java.util.Map;
import java.util.function.Supplier;

/**
 * Internal-only memory-metadata API consumed by agent-system-rest. Auth: shared
 * {@code X-Travel-Key}. Not-owned/missing → 404, invalid input or limit → 409.
 */
@RestController
@RequestMapping("/internal/travel/{tripId}/memories")
@RequiredArgsConstructor
public class InternalTravelMemoryController {

    private final TravelMemoryService     service;
    private final TravelServiceProperties serviceProperties;

    @GetMapping
    public ResponseEntity<List<TravelMemoryDto>> list(
            @RequestHeader(value = "X-Travel-Key", required = false) String key,
            @PathVariable String tripId, @RequestParam String ownerUuid) {
        return handle(key, () -> service.list(tripId, ownerUuid), 200);
    }

    @GetMapping("/{memoryId}")
    public ResponseEntity<TravelMemoryDto> get(
            @RequestHeader(value = "X-Travel-Key", required = false) String key,
            @PathVariable String tripId, @PathVariable String memoryId, @RequestParam String ownerUuid) {
        return handle(key, () -> service.get(tripId, memoryId, ownerUuid), 200);
    }

    @PostMapping
    public ResponseEntity<TravelMemoryDto> create(
            @RequestHeader(value = "X-Travel-Key", required = false) String key,
            @PathVariable String tripId, @RequestParam String ownerUuid,
            @RequestBody Map<String, Object> body) {
        return handle(key, () -> service.create(tripId, ownerUuid, body), 201);
    }

    @PatchMapping("/{memoryId}")
    public ResponseEntity<TravelMemoryDto> update(
            @RequestHeader(value = "X-Travel-Key", required = false) String key,
            @PathVariable String tripId, @PathVariable String memoryId, @RequestParam String ownerUuid,
            @RequestBody Map<String, Object> body) {
        return handle(key, () -> service.update(tripId, memoryId, ownerUuid, body), 200);
    }

    @DeleteMapping("/{memoryId}")
    public ResponseEntity<TravelMemoryDto> delete(
            @RequestHeader(value = "X-Travel-Key", required = false) String key,
            @PathVariable String tripId, @PathVariable String memoryId, @RequestParam String ownerUuid) {
        return handle(key, () -> service.delete(tripId, memoryId, ownerUuid), 200);
    }

    private <T> ResponseEntity<T> handle(String key, Supplier<T> action, int okStatus) {
        if (!validKey(key)) return ResponseEntity.status(401).build();
        try {
            return ResponseEntity.status(okStatus).body(action.get());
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
