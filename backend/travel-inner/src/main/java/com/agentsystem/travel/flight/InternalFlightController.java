package com.agentsystem.travel.flight;

import com.agentsystem.travel.config.TravelServiceProperties;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.List;

/** Internal-only, X-Travel-Key protected — see InternalTravelController. */
@RestController
@RequestMapping("/internal/travel")
@RequiredArgsConstructor
public class InternalFlightController {

    private final FlightService           service;
    private final TravelServiceProperties serviceProperties;

    @GetMapping("/{id}/flights")
    public ResponseEntity<List<FlightService.FlightDto>> list(
            @RequestHeader(value = "X-Travel-Key", required = false) String key,
            @PathVariable String id, @RequestParam String ownerUuid) {
        if (!validKey(key)) return ResponseEntity.status(401).build();
        return ResponseEntity.ok(service.list(id, ownerUuid));
    }

    @PostMapping("/{id}/flights/{flightId}/refresh")
    public ResponseEntity<Void> refresh(
            @RequestHeader(value = "X-Travel-Key", required = false) String key,
            @PathVariable String id, @PathVariable String flightId, @RequestParam String ownerUuid) {
        if (!validKey(key)) return ResponseEntity.status(401).build();
        try {
            service.requestRefresh(id, flightId, ownerUuid);
            return ResponseEntity.accepted().build();
        } catch (IllegalArgumentException e) {
            return ResponseEntity.notFound().build();
        } catch (IllegalStateException e) {
            return ResponseEntity.status(409).build();
        }
    }

    @PostMapping("/flight-reminders/claim")
    public ResponseEntity<List<FlightService.ReminderDto>> claim(
            @RequestHeader(value = "X-Travel-Key", required = false) String key) {
        if (!validKey(key)) return ResponseEntity.status(401).build();
        return ResponseEntity.ok(service.claimReminders());
    }

    @PostMapping("/flight-reminders/{id}/ack")
    public ResponseEntity<Void> ack(
            @RequestHeader(value = "X-Travel-Key", required = false) String key, @PathVariable String id) {
        if (!validKey(key)) return ResponseEntity.status(401).build();
        service.ackReminder(id);
        return ResponseEntity.noContent().build();
    }

    private boolean validKey(String key) {
        String expected = serviceProperties.serviceKey();
        return key != null && expected != null && !expected.isBlank()
                && MessageDigest.isEqual(key.getBytes(StandardCharsets.UTF_8), expected.getBytes(StandardCharsets.UTF_8));
    }
}
