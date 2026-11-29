package com.agentsystem.travel.dto;

import java.time.Instant;

/** Wire shape for a trip file. objectId is consumed by agent-system-rest only; it never reaches the browser. */
public record TravelFileDto(
        String id, String tripId, String objectId, String filename, String category,
        String contentType, long sizeBytes, Instant createdAt) {}
