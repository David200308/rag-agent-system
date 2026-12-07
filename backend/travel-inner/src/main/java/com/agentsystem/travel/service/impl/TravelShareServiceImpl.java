package com.agentsystem.travel.service.impl;

import com.agentsystem.travel.dto.SharedTripDto;
import com.agentsystem.travel.dto.TravelAccessDto;
import com.agentsystem.travel.dto.TravelShareDto;
import com.agentsystem.travel.entity.TravelRecord;
import com.agentsystem.travel.entity.TravelShare;
import com.agentsystem.travel.repository.TravelRecordRepository;
import com.agentsystem.travel.repository.TravelShareRepository;
import com.agentsystem.travel.service.TravelShareService;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.util.*;
import java.util.function.Function;
import java.util.stream.Collectors;

@Slf4j
@Service
@RequiredArgsConstructor
public class TravelShareServiceImpl implements TravelShareService {

    static final String OWNER = "OWNER";
    static final int MAX_EMAIL = 255;

    private final TravelShareRepository  shares;
    private final TravelRecordRepository trips;
    private final ObjectMapper           mapper;

    @Transactional(readOnly = true)
    @Override
    public List<TravelShareDto> list(String tripId, String ownerUuid) {
        requireOwnedTrip(tripId, ownerUuid);
        return shares.findByTripIdAndOwnerUuidOrderByCreatedAtAsc(tripId, ownerUuid)
                .stream().map(TravelShareServiceImpl::toDto).toList();
    }

    @Transactional
    @Override
    public TravelShareDto upsert(String tripId, String ownerUuid, Map<String, Object> body) {
        requireOwnedTrip(tripId, ownerUuid);
        String granteeUuid  = str(body, "granteeUuid");
        String granteeEmail = email(str(body, "granteeEmail"));
        if (granteeUuid == null || granteeUuid.isBlank() || granteeEmail == null) {
            throw new IllegalStateException("Missing grantee");
        }
        if (granteeUuid.equals(ownerUuid)) throw new IllegalStateException("Cannot share a trip with yourself");

        TravelShare s = shares.findByTripIdAndGranteeUuid(tripId, granteeUuid).orElse(null);
        if (s == null) {
            if (shares.countByTripIdAndOwnerUuid(tripId, ownerUuid) >= MAX_SHARES_PER_TRIP) {
                throw new IllegalStateException("Share limit reached for this trip");
            }
            s = new TravelShare();
            s.setId(UUID.randomUUID().toString());
            s.setTripId(tripId);
            s.setOwnerUuid(ownerUuid);
            s.setGranteeUuid(granteeUuid);
            s.setCreatedAt(Instant.now());
        }
        s.setGranteeEmail(granteeEmail);
        s.setOwnerEmail(email(str(body, "ownerEmail")));
        s.setPermission(permission(str(body, "permission")));
        s.setShareExpense(Boolean.TRUE.equals(body.get("expense")));
        s.setShareMemories(Boolean.TRUE.equals(body.get("memories")));
        s.setShareFiles(Boolean.TRUE.equals(body.get("files")));
        s.setUpdatedAt(Instant.now());
        return toDto(shares.save(s));
    }

    @Transactional
    @Override
    public TravelShareDto update(String tripId, String shareId, String ownerUuid, Map<String, Object> body) {
        TravelShare s = shares.findByIdAndTripIdAndOwnerUuid(shareId, tripId, ownerUuid)
                .orElseThrow(() -> new IllegalArgumentException("Not found"));
        if (body.containsKey("permission")) s.setPermission(permission(str(body, "permission")));
        if (body.containsKey("expense"))    s.setShareExpense(Boolean.TRUE.equals(body.get("expense")));
        if (body.containsKey("memories"))   s.setShareMemories(Boolean.TRUE.equals(body.get("memories")));
        if (body.containsKey("files"))      s.setShareFiles(Boolean.TRUE.equals(body.get("files")));
        s.setUpdatedAt(Instant.now());
        return toDto(shares.save(s));
    }

    @Transactional
    @Override
    public void delete(String tripId, String shareId, String ownerUuid) {
        TravelShare s = shares.findByIdAndTripIdAndOwnerUuid(shareId, tripId, ownerUuid)
                .orElseThrow(() -> new IllegalArgumentException("Not found"));
        shares.delete(s);
    }

    @Transactional
    @Override
    public void leave(String tripId, String granteeUuid) {
        TravelShare s = shares.findByTripIdAndGranteeUuid(tripId, granteeUuid)
                .orElseThrow(() -> new IllegalArgumentException("Not found"));
        shares.delete(s);
    }

    @Transactional(readOnly = true)
    @Override
    public TravelAccessDto access(String tripId, String userUuid) {
        if (userUuid == null || userUuid.isBlank()) throw new IllegalArgumentException("Not found");
        TravelRecord trip = trips.findById(tripId).orElseThrow(() -> new IllegalArgumentException("Not found"));
        if (userUuid.equals(trip.getOwnerUuid())) {
            return new TravelAccessDto(tripId, trip.getOwnerUuid(), OWNER, true, true, true);
        }
        TravelShare s = shares.findByTripIdAndGranteeUuid(tripId, userUuid)
                .filter(x -> x.getOwnerUuid().equals(trip.getOwnerUuid()))
                .orElseThrow(() -> new IllegalArgumentException("Not found"));
        return new TravelAccessDto(tripId, trip.getOwnerUuid(), s.getPermission(),
                s.isShareExpense(), s.isShareMemories(), s.isShareFiles());
    }

    @Transactional(readOnly = true)
    @Override
    public List<SharedTripDto> sharedWith(String granteeUuid) {
        List<TravelShare> mine = shares.findByGranteeUuid(granteeUuid);
        if (mine.isEmpty()) return List.of();
        Map<String, TravelRecord> byId = trips.findAllById(mine.stream().map(TravelShare::getTripId).toList())
                .stream().collect(Collectors.toMap(TravelRecord::getId, Function.identity()));
        List<SharedTripDto> out = new ArrayList<>();
        for (TravelShare s : mine) {
            TravelRecord r = byId.get(s.getTripId());
            if (r == null || !r.getOwnerUuid().equals(s.getOwnerUuid())) continue;
            out.add(new SharedTripDto(r.getId(), r.getTitle(), r.getStartDate(), r.getEndDate(),
                    parseStops(r), r.getNotes(), r.getCreatedAt(), r.getUpdatedAt(),
                    s.getOwnerEmail(), s.getPermission(),
                    s.isShareExpense(), s.isShareMemories(), s.isShareFiles()));
        }
        out.sort(Comparator.comparing(SharedTripDto::startDate, Comparator.nullsLast(Comparator.reverseOrder())));
        return out;
    }

    // ── helpers ──────────────────────────────────────────────────────────────

    private void requireOwnedTrip(String tripId, String ownerUuid) {
        TravelRecord trip = trips.findById(tripId).orElse(null);
        if (trip == null || ownerUuid == null || !ownerUuid.equals(trip.getOwnerUuid())) {
            throw new IllegalArgumentException("Not found");
        }
    }

    static String permission(String raw) {
        if (raw == null) return TravelShare.READ;
        String p = raw.trim().toUpperCase(Locale.ROOT);
        if (p.equals(TravelShare.READ) || p.equals(TravelShare.WRITE)) return p;
        throw new IllegalStateException("Invalid permission");
    }

    static String email(String raw) {
        if (raw == null) return null;
        String e = raw.trim().toLowerCase(Locale.ROOT);
        if (e.isEmpty()) return null;
        if (e.length() > MAX_EMAIL || e.indexOf('@') < 1) throw new IllegalStateException("Invalid email");
        return e;
    }

    private List<Map<String, Object>> parseStops(TravelRecord r) {
        String json = r.getStopsJson();
        if (json == null || json.isBlank()) return List.of();
        try {
            return mapper.readValue(json, new TypeReference<List<Map<String, Object>>>() {});
        } catch (Exception e) {
            log.warn("Failed to parse stops for record {}", r.getId(), e);
            return List.of();
        }
    }

    private static String str(Map<String, Object> body, String key) {
        Object v = body.get(key);
        return v != null ? v.toString() : null;
    }

    private static TravelShareDto toDto(TravelShare s) {
        return new TravelShareDto(s.getId(), s.getTripId(), s.getGranteeEmail(), s.getPermission(),
                s.isShareExpense(), s.isShareMemories(), s.isShareFiles(), s.getCreatedAt(), s.getUpdatedAt());
    }
}
