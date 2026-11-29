package com.agentsystem.travel.controller;

import com.agentsystem.travel.config.TravelServiceProperties;
import com.agentsystem.travel.dto.TravelFileDto;
import com.agentsystem.travel.service.TravelFileService;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.List;
import java.util.Map;
import java.util.function.Supplier;

/**
 * Internal-only file-metadata API consumed by agent-system-rest's TravelInnerClient.
 * Auth: shared {@code X-Travel-Key}. Not-owned and missing both map to 404.
 */
@RestController
@RequestMapping("/internal/travel")
@RequiredArgsConstructor
public class InternalTravelFileController {

    private final TravelFileService       service;
    private final TravelServiceProperties serviceProperties;

    @GetMapping("/file-categories")
    public ResponseEntity<List<String>> categories(
            @RequestHeader(value = "X-Travel-Key", required = false) String key,
            @RequestParam String ownerUuid) {
        if (!validKey(key)) return ResponseEntity.status(401).build();
        return ResponseEntity.ok(service.categories(ownerUuid));
    }

    @GetMapping("/{tripId}/files")
    public ResponseEntity<List<TravelFileDto>> list(
            @RequestHeader(value = "X-Travel-Key", required = false) String key,
            @PathVariable String tripId, @RequestParam String ownerUuid) {
        return handle(key, () -> service.list(tripId, ownerUuid), 200);
    }

    @GetMapping("/{tripId}/files/{fileId}")
    public ResponseEntity<TravelFileDto> get(
            @RequestHeader(value = "X-Travel-Key", required = false) String key,
            @PathVariable String tripId, @PathVariable String fileId, @RequestParam String ownerUuid) {
        return handle(key, () -> service.get(tripId, fileId, ownerUuid), 200);
    }

    @PostMapping("/{tripId}/files")
    public ResponseEntity<TravelFileDto> create(
            @RequestHeader(value = "X-Travel-Key", required = false) String key,
            @PathVariable String tripId, @RequestParam String ownerUuid,
            @RequestBody Map<String, Object> body) {
        return handle(key, () -> service.create(tripId, ownerUuid, body), 201);
    }

    @PatchMapping("/{tripId}/files/{fileId}")
    public ResponseEntity<TravelFileDto> update(
            @RequestHeader(value = "X-Travel-Key", required = false) String key,
            @PathVariable String tripId, @PathVariable String fileId, @RequestParam String ownerUuid,
            @RequestBody Map<String, Object> body) {
        return handle(key, () -> service.update(tripId, fileId, ownerUuid, body), 200);
    }

    @DeleteMapping("/{tripId}/files/{fileId}")
    public ResponseEntity<TravelFileDto> delete(
            @RequestHeader(value = "X-Travel-Key", required = false) String key,
            @PathVariable String tripId, @PathVariable String fileId, @RequestParam String ownerUuid) {
        return handle(key, () -> service.delete(tripId, fileId, ownerUuid), 200);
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
