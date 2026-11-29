package com.agentsystem.travel.service;

import com.agentsystem.travel.dto.TravelFileDto;

import java.util.List;
import java.util.Map;

/**
 * Metadata for files attached to a trip. Every method is owner-scoped: a trip or file the
 * caller doesn't own is reported as not found ({@link IllegalArgumentException}), so ids
 * belonging to other users are never confirmed to exist.
 */
public interface TravelFileService {

    int MAX_FILES_PER_TRIP = 50;

    List<TravelFileDto> list(String tripId, String ownerUuid);

    TravelFileDto get(String tripId, String fileId, String ownerUuid);

    /** Body: objectId, filename, contentType, sizeBytes, category (optional). */
    TravelFileDto create(String tripId, String ownerUuid, Map<String, Object> body);

    /** Body: category and/or filename. */
    TravelFileDto update(String tripId, String fileId, String ownerUuid, Map<String, Object> body);

    /** Removes the metadata row and returns it, so the caller can delete the stored object. */
    TravelFileDto delete(String tripId, String fileId, String ownerUuid);

    /** Distinct category labels this owner has used across all trips (for suggestions). */
    List<String> categories(String ownerUuid);
}
