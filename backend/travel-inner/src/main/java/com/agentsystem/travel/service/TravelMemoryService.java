package com.agentsystem.travel.service;

import com.agentsystem.travel.dto.TravelMemoryDto;

import java.util.List;
import java.util.Map;

/**
 * Photo memories attached to a trip. Owner-scoped throughout: trips/memories the caller
 * doesn't own are reported as not found ({@link IllegalArgumentException}).
 * Invalid input → {@link IllegalStateException}.
 */
public interface TravelMemoryService {

    int MAX_MEMORIES_PER_TRIP = 500;

    List<TravelMemoryDto> list(String tripId, String ownerUuid);

    TravelMemoryDto get(String tripId, String memoryId, String ownerUuid);

    /**
     * Body: originalObjectId, originalFilename, originalContentType, originalSize (required);
     * thumbObjectId, width, height, caption, location, takenDate, takenTime (optional).
     */
    TravelMemoryDto create(String tripId, String ownerUuid, Map<String, Object> body);

    /**
     * User-editable: caption, location, takenDate, takenTime (blank clears).
     * Internal (set by agent-system-rest after validating the bytes): previewObjectId,
     * videoObjectId, videoSize, width, height.
     */
    TravelMemoryDto update(String tripId, String memoryId, String ownerUuid, Map<String, Object> body);

    /** Removes the row and returns it so the caller can delete the stored objects. */
    TravelMemoryDto delete(String tripId, String memoryId, String ownerUuid);
}
