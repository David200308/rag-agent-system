package com.agentsystem.travel.dto;

import java.time.Instant;

/** A share as the trip owner sees it. */
public record TravelShareDto(
        String id, String tripId, String granteeEmail, String permission,
        boolean expense, boolean memories, boolean files,
        Instant createdAt, Instant updatedAt) {}
