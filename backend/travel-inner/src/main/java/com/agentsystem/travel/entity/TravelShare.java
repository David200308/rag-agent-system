package com.agentsystem.travel.entity;

import jakarta.persistence.*;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

import java.time.Instant;

/** One trip shared by its owner with one other registered user. */
@Entity
@Table(name = "travel_shares")
@Getter
@Setter
@NoArgsConstructor
public class TravelShare {

    public static final String READ  = "READ";
    public static final String WRITE = "WRITE";

    @Id
    @Column(length = 36)
    private String id;

    @Column(name = "trip_id", nullable = false, length = 36)
    private String tripId;

    @Column(name = "owner_uuid", nullable = false, length = 36)
    private String ownerUuid;

    @Column(name = "owner_email", length = 255)
    private String ownerEmail;

    @Column(name = "grantee_uuid", nullable = false, length = 36)
    private String granteeUuid;

    @Column(name = "grantee_email", nullable = false, length = 255)
    private String granteeEmail;

    @Column(nullable = false, length = 8)
    private String permission = READ;

    @Column(name = "share_expense", nullable = false)
    private boolean shareExpense;

    @Column(name = "share_memories", nullable = false)
    private boolean shareMemories;

    @Column(name = "share_files", nullable = false)
    private boolean shareFiles;

    @Column(name = "created_at", nullable = false)
    private Instant createdAt = Instant.now();

    @Column(name = "updated_at", nullable = false)
    private Instant updatedAt = Instant.now();
}
