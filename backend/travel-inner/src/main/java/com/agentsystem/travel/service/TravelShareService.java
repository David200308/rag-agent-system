package com.agentsystem.travel.service;

import com.agentsystem.travel.dto.SharedTripDto;
import com.agentsystem.travel.dto.TravelAccessDto;
import com.agentsystem.travel.dto.TravelShareDto;

import java.util.List;
import java.util.Map;

/**
 * Sharing a trip with other registered users. Management calls are owner-scoped: a trip
 * the caller doesn't own is reported as not found ({@link IllegalArgumentException});
 * invalid input or a limit → {@link IllegalStateException}.
 */
public interface TravelShareService {

    int MAX_SHARES_PER_TRIP = 20;

    List<TravelShareDto> list(String tripId, String ownerUuid);

    /**
     * Creates or replaces the share for this grantee. Body: granteeUuid, granteeEmail,
     * ownerEmail, permission (READ|WRITE), expense, memories, files.
     */
    TravelShareDto upsert(String tripId, String ownerUuid, Map<String, Object> body);

    /** Body: any of permission, expense, memories, files. */
    TravelShareDto update(String tripId, String shareId, String ownerUuid, Map<String, Object> body);

    void delete(String tripId, String shareId, String ownerUuid);

    /** The caller removes a trip someone shared with them. */
    void leave(String tripId, String granteeUuid);

    /** Not found when the user neither owns the trip nor has it shared with them. */
    TravelAccessDto access(String tripId, String userUuid);

    List<SharedTripDto> sharedWith(String granteeUuid);
}
