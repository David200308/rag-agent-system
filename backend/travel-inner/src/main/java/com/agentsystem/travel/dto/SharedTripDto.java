package com.agentsystem.travel.dto;

import java.time.Instant;
import java.util.List;
import java.util.Map;

/**
 * A trip someone else shared with the caller: basic info only (no expenses, no owner uuid,
 * no allow_chat flag) plus the access the owner granted.
 */
public record SharedTripDto(
        String id, String title, String startDate, String endDate,
        List<Map<String, Object>> stops, String notes,
        Instant createdAt, Instant updatedAt,
        String ownerEmail, String permission,
        boolean expense, boolean memories, boolean files) {}
