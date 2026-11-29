package com.agentsystem.travel.service.impl;

import com.agentsystem.travel.dto.TravelMemoryDto;
import com.agentsystem.travel.entity.TravelMemory;
import com.agentsystem.travel.entity.TravelRecord;
import com.agentsystem.travel.repository.TravelMemoryRepository;
import com.agentsystem.travel.repository.TravelRecordRepository;
import com.agentsystem.travel.service.TravelMemoryService;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.format.DateTimeParseException;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.regex.Pattern;

@Service
@RequiredArgsConstructor
public class TravelMemoryServiceImpl implements TravelMemoryService {

    static final int MAX_FILENAME = 255;
    static final int MAX_CAPTION  = 2000;
    static final int MAX_LOCATION = 200;
    static final int MAX_DIMENSION = 100_000;

    private static final Pattern DATE = Pattern.compile("\\d{4}-\\d{2}-\\d{2}");
    private static final Pattern TIME = Pattern.compile("\\d{2}:\\d{2}");

    private final TravelMemoryRepository memories;
    private final TravelRecordRepository trips;

    @Transactional(readOnly = true)
    @Override
    public List<TravelMemoryDto> list(String tripId, String ownerUuid) {
        requireOwnedTrip(tripId, ownerUuid);
        return memories.findByTripIdAndOwnerUuidOrderByCreatedAtAsc(tripId, ownerUuid)
                .stream().map(TravelMemoryServiceImpl::toDto).toList();
    }

    @Transactional(readOnly = true)
    @Override
    public TravelMemoryDto get(String tripId, String memoryId, String ownerUuid) {
        return toDto(requireOwned(tripId, memoryId, ownerUuid));
    }

    @Transactional
    @Override
    public TravelMemoryDto create(String tripId, String ownerUuid, Map<String, Object> body) {
        requireOwnedTrip(tripId, ownerUuid);
        if (memories.countByTripIdAndOwnerUuid(tripId, ownerUuid) >= MAX_MEMORIES_PER_TRIP) {
            throw new IllegalStateException("Memory limit reached for this trip");
        }
        String objectId    = str(body, "originalObjectId");
        String filename    = InputSanitizer.filename(str(body, "originalFilename"), MAX_FILENAME);
        String contentType = str(body, "originalContentType");
        Long   size        = longOrNull(body.get("originalSize"));
        if (blank(objectId) || filename == null || blank(contentType) || size == null || size < 0) {
            throw new IllegalStateException("Missing or invalid memory fields");
        }

        TravelMemory m = new TravelMemory();
        m.setId(UUID.randomUUID().toString());
        m.setTripId(tripId);
        m.setOwnerUuid(ownerUuid);
        m.setOriginalObjectId(objectId);
        m.setOriginalFilename(filename);
        m.setOriginalContentType(contentType);
        m.setOriginalSize(size);
        m.setThumbObjectId(blankToNull(str(body, "thumbObjectId")));
        m.setCreatedAt(Instant.now());
        applyUserFields(m, body);
        applyDimensions(m, body);
        return toDto(memories.save(m));
    }

    @Transactional
    @Override
    public TravelMemoryDto update(String tripId, String memoryId, String ownerUuid, Map<String, Object> body) {
        TravelMemory m = requireOwned(tripId, memoryId, ownerUuid);
        applyUserFields(m, body);
        applyDimensions(m, body);
        if (body.containsKey("previewObjectId")) m.setPreviewObjectId(blankToNull(str(body, "previewObjectId")));
        if (body.containsKey("videoObjectId")) {
            m.setVideoObjectId(blankToNull(str(body, "videoObjectId")));
            m.setVideoSize(m.getVideoObjectId() == null ? null : longOrNull(body.get("videoSize")));
        }
        return toDto(memories.save(m));
    }

    @Transactional
    @Override
    public TravelMemoryDto delete(String tripId, String memoryId, String ownerUuid) {
        TravelMemory m = requireOwned(tripId, memoryId, ownerUuid);
        memories.delete(m);
        return toDto(m);
    }

    // ── helpers ──────────────────────────────────────────────────────────────

    private void applyUserFields(TravelMemory m, Map<String, Object> body) {
        if (body.containsKey("caption"))   m.setCaption(InputSanitizer.text(str(body, "caption"), MAX_CAPTION));
        if (body.containsKey("location"))  m.setLocation(InputSanitizer.label(str(body, "location"), MAX_LOCATION));
        if (body.containsKey("takenDate")) m.setTakenDate(validDate(str(body, "takenDate")));
        if (body.containsKey("takenTime")) m.setTakenTime(validTime(str(body, "takenTime")));
    }

    private static void applyDimensions(TravelMemory m, Map<String, Object> body) {
        if (body.containsKey("width"))  m.setWidth(dimension(body.get("width")));
        if (body.containsKey("height")) m.setHeight(dimension(body.get("height")));
    }

    static String validDate(String raw) {
        if (blank(raw)) return null;
        String d = raw.trim();
        try {
            if (DATE.matcher(d).matches()) {
                LocalDate.parse(d);
                return d;
            }
        } catch (DateTimeParseException ignored) { /* fall through */ }
        throw new IllegalStateException("Invalid date");
    }

    static String validTime(String raw) {
        if (blank(raw)) return null;
        String t = raw.trim();
        try {
            if (TIME.matcher(t).matches()) {
                LocalTime.parse(t);
                return t;
            }
        } catch (DateTimeParseException ignored) { /* fall through */ }
        throw new IllegalStateException("Invalid time");
    }

    private static Integer dimension(Object v) {
        Long n = longOrNull(v);
        if (n == null) return null;
        if (n <= 0 || n > MAX_DIMENSION) throw new IllegalStateException("Invalid dimension");
        return n.intValue();
    }

    private void requireOwnedTrip(String tripId, String ownerUuid) {
        TravelRecord trip = trips.findById(tripId).orElse(null);
        if (trip == null || ownerUuid == null || !ownerUuid.equals(trip.getOwnerUuid())) {
            throw new IllegalArgumentException("Not found");
        }
    }

    private TravelMemory requireOwned(String tripId, String memoryId, String ownerUuid) {
        return memories.findByIdAndTripIdAndOwnerUuid(memoryId, tripId, ownerUuid)
                .orElseThrow(() -> new IllegalArgumentException("Not found"));
    }

    private static Long longOrNull(Object v) {
        if (v instanceof Number n) return n.longValue();
        if (v instanceof String s && !s.isBlank()) {
            try { return Long.parseLong(s.trim()); } catch (NumberFormatException e) { throw new IllegalStateException("Invalid number"); }
        }
        return null;
    }

    private static boolean blank(String s) { return s == null || s.isBlank(); }

    private static String blankToNull(String s) { return blank(s) ? null : s; }

    private static String str(Map<String, Object> body, String key) {
        Object v = body.get(key);
        return v != null ? v.toString() : null;
    }

    private static TravelMemoryDto toDto(TravelMemory m) {
        return new TravelMemoryDto(m.getId(), m.getTripId(),
                m.getOriginalObjectId(), m.getOriginalFilename(), m.getOriginalContentType(), m.getOriginalSize(),
                m.getThumbObjectId(), m.getPreviewObjectId(), m.getVideoObjectId(), m.getVideoSize(),
                m.getWidth(), m.getHeight(),
                m.getCaption(), m.getLocation(), m.getTakenDate(), m.getTakenTime(),
                m.getCreatedAt());
    }
}
