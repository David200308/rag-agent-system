package com.agentsystem.travel.entity;

import jakarta.persistence.*;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

import java.time.Instant;

/** One photo (optionally a Live Photo) in a trip's memory album. Bytes live in storage-inner. */
@Entity
@Table(name = "travel_memories")
@Getter
@Setter
@NoArgsConstructor
public class TravelMemory {

    @Id
    @Column(length = 36)
    private String id;

    @Column(name = "trip_id", nullable = false, length = 36)
    private String tripId;

    @Column(name = "owner_uuid", nullable = false, length = 36)
    private String ownerUuid;

    @Column(name = "original_object_id", nullable = false, length = 36)
    private String originalObjectId;

    @Column(name = "original_filename", nullable = false, length = 255)
    private String originalFilename;

    @Column(name = "original_content_type", nullable = false, length = 64)
    private String originalContentType;

    @Column(name = "original_size", nullable = false)
    private long originalSize;

    @Column(name = "thumb_object_id", length = 36)
    private String thumbObjectId;

    @Column(name = "preview_object_id", length = 36)
    private String previewObjectId;

    @Column(name = "video_object_id", length = 36)
    private String videoObjectId;

    @Column(name = "video_size")
    private Long videoSize;

    private Integer width;
    private Integer height;

    @Column(columnDefinition = "TEXT")
    private String caption;

    @Column(length = 200)
    private String location;

    @Column(name = "taken_date", length = 10)
    private String takenDate;

    @Column(name = "taken_time", length = 5)
    private String takenTime;

    @Column(name = "created_at", nullable = false)
    private Instant createdAt = Instant.now();
}
