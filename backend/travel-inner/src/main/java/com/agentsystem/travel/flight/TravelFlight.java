package com.agentsystem.travel.flight;

import jakarta.persistence.*;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

import java.time.Instant;

@Entity
@Table(name = "travel_flights")
@Getter
@Setter
@NoArgsConstructor
public class TravelFlight {

    public static final String PENDING   = "PENDING";
    public static final String OK        = "OK";
    public static final String NOT_FOUND = "NOT_FOUND";

    @Id
    @Column(length = 36)
    private String id;

    @Column(name = "trip_id", nullable = false, length = 36)
    private String tripId;

    @Column(name = "owner_uuid", nullable = false, length = 36)
    private String ownerUuid;

    @Column(name = "flight_number", nullable = false, length = 10)
    private String flightNumber;

    @Column(name = "flight_date", nullable = false, length = 10)
    private String flightDate;

    @Column(name = "date_assumed", nullable = false)
    private boolean dateAssumed;

    @Column(name = "from_city")
    private String fromCity;

    @Column(name = "to_city")
    private String toCity;

    @Column(name = "remind_hours")
    private Integer remindHours;

    @Column(nullable = false, length = 16)
    private String status = PENDING;

    @Column(name = "details_json", columnDefinition = "TEXT")
    private String detailsJson;

    @Column(name = "departure_utc")
    private Instant departureUtc;

    @Column(name = "last_attempt_at")
    private Instant lastAttemptAt;

    @Column(name = "fetched_at")
    private Instant fetchedAt;

    @Column(name = "claimed_at")
    private Instant claimedAt;

    @Column(name = "reminder_sent_at")
    private Instant reminderSentAt;
}
