package com.agentsystem.travel.dto;

/**
 * What a given user may do with a trip. role is OWNER, READ or WRITE. For the owner every
 * section flag is true. ownerUuid is the identity agent-system-rest acts as when reading or
 * writing the trip's data (and its stored objects) on a grantee's behalf.
 */
public record TravelAccessDto(
        String tripId, String ownerUuid, String role,
        boolean expense, boolean memories, boolean files) {}
