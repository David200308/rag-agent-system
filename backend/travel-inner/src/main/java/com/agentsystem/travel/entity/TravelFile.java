package com.agentsystem.travel.entity;

import jakarta.persistence.*;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

import java.time.Instant;

/** A file (ticket, booking, doc) attached to a trip. Bytes live in storage-inner. */
@Entity
@Table(name = "travel_files")
@Getter
@Setter
@NoArgsConstructor
public class TravelFile {

    @Id
    @Column(length = 36)
    private String id;

    @Column(name = "trip_id", nullable = false, length = 36)
    private String tripId;

    @Column(name = "owner_uuid", nullable = false, length = 36)
    private String ownerUuid;

    @Column(name = "object_id", nullable = false, length = 36)
    private String objectId;

    @Column(nullable = false, length = 255)
    private String filename;

    @Column(length = 64)
    private String category;

    @Column(name = "content_type", nullable = false, length = 128)
    private String contentType;

    @Column(name = "size_bytes", nullable = false)
    private long sizeBytes;

    @Column(name = "created_at", nullable = false)
    private Instant createdAt = Instant.now();
}
