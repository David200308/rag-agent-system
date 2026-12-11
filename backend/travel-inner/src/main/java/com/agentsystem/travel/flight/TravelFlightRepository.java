package com.agentsystem.travel.flight;

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.util.List;

/**
 * Writes are targeted UPDATEs rather than entity saves: lookups take seconds and run beside
 * reminder delivery and trip deletion, and must not resurrect or overwrite those rows.
 */
public interface TravelFlightRepository extends JpaRepository<TravelFlight, String> {

    List<TravelFlight> findByTripId(String tripId);

    List<TravelFlight> findByTripIdAndOwnerUuidOrderByFlightDateAsc(String tripId, String ownerUuid);

    List<TravelFlight> findByFlightDateGreaterThanEqualOrderByFlightDateAsc(String date);

    @Transactional
    void deleteByTripIdAndOwnerUuid(String tripId, String ownerUuid);

    @Transactional
    @Modifying
    @Query("delete from TravelFlight f where f.id = :id")
    int remove(String id);

    @Transactional
    @Modifying
    @Query("""
            update TravelFlight f set f.status = 'OK', f.detailsJson = :json, f.departureUtc = :departure,
                   f.fetchedAt = :now, f.lastAttemptAt = :now where f.id = :id""")
    int saveDetails(String id, String json, Instant departure, Instant now);

    /** A failed lookup keeps any details we already have. */
    @Transactional
    @Modifying
    @Query("""
            update TravelFlight f set f.lastAttemptAt = :now,
                   f.status = case when f.detailsJson is null then 'NOT_FOUND' else f.status end
            where f.id = :id""")
    int markNotFound(String id, Instant now);

    @Transactional
    @Modifying
    @Query("update TravelFlight f set f.lastAttemptAt = :now where f.id = :id")
    int markAttempt(String id, Instant now);

    /** Changing the reminder re-arms it. */
    @Transactional
    @Modifying
    @Query("""
            update TravelFlight f set f.remindHours = :hours, f.reminderSentAt = null, f.claimedAt = null
            where f.id = :id""")
    int setReminder(String id, Integer hours);

    @Transactional
    @Modifying
    @Query("update TravelFlight f set f.dateAssumed = :assumed, f.fromCity = :from, f.toCity = :to where f.id = :id")
    int setSegment(String id, boolean assumed, String from, String to);

    /** Keeps the departure time: the user's own reminder depends on it. */
    @Transactional
    @Modifying
    @Query("""
            update TravelFlight f set f.detailsJson = null, f.fetchedAt = null,
                   f.status = 'PENDING' where f.fetchedAt < :before""")
    int purgeFetchedBefore(Instant before);

    @Query("""
            select f from TravelFlight f where f.remindHours is not null and f.reminderSentAt is null
              and f.departureUtc > :now and f.departureUtc < :until""")
    List<TravelFlight> findReminderCandidates(Instant now, Instant until);

    @Transactional
    @Modifying
    @Query("""
            update TravelFlight f set f.claimedAt = :now where f.id = :id and f.reminderSentAt is null
              and (f.claimedAt is null or f.claimedAt < :staleBefore)""")
    int claim(String id, Instant now, Instant staleBefore);

    @Transactional
    @Modifying
    @Query("update TravelFlight f set f.reminderSentAt = :now where f.id = :id")
    int markReminded(String id, Instant now);

    @Transactional
    @Modifying
    @Query(value = "INSERT IGNORE INTO flight_api_usage (month, units) VALUES (:month, 0)", nativeQuery = true)
    int ensureUsageMonth(String month);

    /** Returns 1 when the spend fits under the cap, 0 when it doesn't. */
    @Transactional
    @Modifying
    @Query(value = "UPDATE flight_api_usage SET units = units + :units WHERE month = :month AND units + :units <= :cap",
            nativeQuery = true)
    int spendUnits(String month, int units, int cap);
}
