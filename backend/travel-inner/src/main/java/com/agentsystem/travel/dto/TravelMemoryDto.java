package com.agentsystem.travel.dto;

import java.time.Instant;

/** Wire shape for a memory. The *ObjectId fields are for agent-system-rest only; never sent to the browser. */
public record TravelMemoryDto(
        String id, String tripId,
        String originalObjectId, String originalFilename, String originalContentType, long originalSize,
        String thumbObjectId, String previewObjectId, String videoObjectId, Long videoSize,
        Integer width, Integer height,
        String caption, String location, String takenDate, String takenTime,
        Instant createdAt) {}
