package com.agentsystem.travel.service.impl;

import com.agentsystem.travel.dto.TravelFileDto;
import com.agentsystem.travel.entity.TravelFile;
import com.agentsystem.travel.entity.TravelRecord;
import com.agentsystem.travel.repository.TravelFileRepository;
import com.agentsystem.travel.repository.TravelRecordRepository;
import com.agentsystem.travel.service.TravelFileService;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;

@Service
@RequiredArgsConstructor
public class TravelFileServiceImpl implements TravelFileService {

    static final int MAX_FILENAME = 255;
    static final int MAX_CATEGORY = 64;

    private final TravelFileRepository   files;
    private final TravelRecordRepository trips;

    @Transactional(readOnly = true)
    @Override
    public List<TravelFileDto> list(String tripId, String ownerUuid) {
        requireOwnedTrip(tripId, ownerUuid);
        return files.findByTripIdAndOwnerUuidOrderByCreatedAtDesc(tripId, ownerUuid)
                .stream().map(TravelFileServiceImpl::toDto).toList();
    }

    @Transactional(readOnly = true)
    @Override
    public TravelFileDto get(String tripId, String fileId, String ownerUuid) {
        return toDto(requireOwnedFile(tripId, fileId, ownerUuid));
    }

    @Transactional
    @Override
    public TravelFileDto create(String tripId, String ownerUuid, Map<String, Object> body) {
        requireOwnedTrip(tripId, ownerUuid);
        if (files.countByTripIdAndOwnerUuid(tripId, ownerUuid) >= MAX_FILES_PER_TRIP) {
            throw new IllegalStateException("File limit reached for this trip");
        }
        String objectId    = str(body, "objectId");
        String filename    = cleanFilename(str(body, "filename"));
        String contentType = str(body, "contentType");
        Object size        = body.get("sizeBytes");
        if (objectId == null || objectId.isBlank() || filename == null
                || contentType == null || !(size instanceof Number n) || n.longValue() < 0) {
            throw new IllegalStateException("Missing or invalid file fields");
        }

        TravelFile f = new TravelFile();
        f.setId(UUID.randomUUID().toString());
        f.setTripId(tripId);
        f.setOwnerUuid(ownerUuid);
        f.setObjectId(objectId);
        f.setFilename(filename);
        f.setCategory(cleanCategory(str(body, "category")));
        f.setContentType(contentType);
        f.setSizeBytes(n.longValue());
        f.setCreatedAt(Instant.now());
        return toDto(files.save(f));
    }

    @Transactional
    @Override
    public TravelFileDto update(String tripId, String fileId, String ownerUuid, Map<String, Object> body) {
        TravelFile f = requireOwnedFile(tripId, fileId, ownerUuid);
        if (body.containsKey("category")) f.setCategory(cleanCategory(str(body, "category")));
        if (body.containsKey("filename")) {
            String name = cleanFilename(str(body, "filename"));
            if (name == null) throw new IllegalStateException("Filename cannot be empty");
            f.setFilename(name);
        }
        return toDto(files.save(f));
    }

    @Transactional
    @Override
    public TravelFileDto delete(String tripId, String fileId, String ownerUuid) {
        TravelFile f = requireOwnedFile(tripId, fileId, ownerUuid);
        files.delete(f);
        return toDto(f);
    }

    @Transactional(readOnly = true)
    @Override
    public List<String> categories(String ownerUuid) {
        return files.findDistinctCategoriesByOwnerUuid(ownerUuid);
    }

    // ── helpers ──────────────────────────────────────────────────────────────

    private void requireOwnedTrip(String tripId, String ownerUuid) {
        TravelRecord trip = trips.findById(tripId).orElse(null);
        if (trip == null || ownerUuid == null || !ownerUuid.equals(trip.getOwnerUuid())) {
            throw new IllegalArgumentException("Not found");
        }
    }

    private TravelFile requireOwnedFile(String tripId, String fileId, String ownerUuid) {
        return files.findByIdAndTripIdAndOwnerUuid(fileId, tripId, ownerUuid)
                .orElseThrow(() -> new IllegalArgumentException("Not found"));
    }

    /** Strips any path component and control chars; null when nothing usable remains. */
    static String cleanFilename(String raw) {
        if (raw == null) return null;
        String name = raw.replace('\\', '/');
        name = name.substring(name.lastIndexOf('/') + 1);
        name = stripControl(name).trim();
        if (name.isEmpty() || name.equals(".") || name.equals("..")) return null;
        return name.length() > MAX_FILENAME ? name.substring(0, MAX_FILENAME) : name;
    }

    /** Blank → null (uncategorised). */
    static String cleanCategory(String raw) {
        if (raw == null) return null;
        String c = stripControl(raw).trim().replaceAll("\\s+", " ");
        if (c.isEmpty()) return null;
        return c.length() > MAX_CATEGORY ? c.substring(0, MAX_CATEGORY) : c;
    }

    private static String stripControl(String s) {
        return s.codePoints()
                .filter(cp -> !Character.isISOControl(cp)
                        && Character.getType(cp) != Character.FORMAT)   // e.g. RTL override
                .collect(StringBuilder::new, StringBuilder::appendCodePoint, StringBuilder::append)
                .toString();
    }

    private static String str(Map<String, Object> body, String key) {
        Object v = body.get(key);
        return v != null ? v.toString() : null;
    }

    private static TravelFileDto toDto(TravelFile f) {
        return new TravelFileDto(f.getId(), f.getTripId(), f.getObjectId(), f.getFilename(),
                f.getCategory(), f.getContentType(), f.getSizeBytes(), f.getCreatedAt());
    }
}
