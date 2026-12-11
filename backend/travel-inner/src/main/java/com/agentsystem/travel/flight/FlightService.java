package com.agentsystem.travel.flight;

import com.agentsystem.travel.entity.TravelRecord;
import com.agentsystem.travel.flight.FlightSegments.Segment;
import com.agentsystem.travel.repository.TravelRecordRepository;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.annotation.PreDestroy;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.event.TransactionalEventListener;
import org.springframework.web.client.HttpClientErrorException;
import org.springframework.web.client.RestClientException;

import java.time.*;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

/**
 * Keeps details for a trip's upcoming flights. A flight is looked up once, when it is first added,
 * and after that only when the user asks for a refresh. Past flights are never looked up.
 *
 * <p>All lookups run on one thread: the free plan allows one request per second, and it keeps
 * two saves of the same trip from racing.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class FlightService {

    static final int UNITS_PER_LOOKUP = 2;
    /** Furthest ahead the provider publishes schedules. */
    static final int HORIZON_DAYS = 365;
    /** The provider's limit on keeping its data. */
    static final Duration RETENTION = Duration.ofDays(7);
    /** Minimum gap between lookups of one flight, so repeated clicks don't drain the quota. */
    static final Duration REFRESH_COOLDOWN = Duration.ofMinutes(5);
    static final Duration CLAIM_LEASE = Duration.ofMinutes(15);

    private final TravelFlightRepository flights;
    private final TravelRecordRepository trips;
    private final FlightLookupClient     lookup;
    private final FlightProperties       props;
    private final ObjectMapper           mapper;

    private final ExecutorService worker = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "flight-lookup");
        t.setDaemon(true);
        return t;
    });

    /** Flights queued or being looked up right now; in memory, so a restart simply clears it. */
    private final Set<String> inFlight = ConcurrentHashMap.newKeySet();

    /** {@code refreshing}: a lookup is under way, so the client should check back. */
    public record FlightDto(String id, boolean refreshing, String flightNumber, String flightDate, boolean dateAssumed, String status,
                            boolean lookupEnabled, FlightDetails details, Instant fetchedAt) {}

    public record ReminderDto(String id, String ownerUuid, String flightNumber, String flightDate,
                              String fromCity, String toCity, Instant departureUtc, FlightDetails details) {}

    // ── Triggers ───────────────────────────────────────────────────────────────

    @TransactionalEventListener
    public void onStopsChanged(TripStopsChanged e) {
        submit(() -> trips.findById(e.tripId()).ifPresent(t -> { sync(t); fetchNew(t.getId()); }));
    }

    /** Picks up upcoming flights that were never looked up, such as those saved before this feature. */
    @EventListener(ApplicationReadyEvent.class)
    public void onStartup() {
        submit(() -> { syncUpcomingTrips(); fetchNeverTried(); });
    }

    @Scheduled(fixedDelay = 24, initialDelay = 1, timeUnit = TimeUnit.HOURS)
    public void purgeExpired() { flights.purgeFetchedBefore(Instant.now().minus(RETENTION)); }

    /**
     * Queues a background lookup and returns at once; poll {@link #list} for the result.
     *
     * @throws IllegalArgumentException when the trip has no such flight
     * @throws IllegalStateException    when it was just looked up, has already flown, or lookups are off
     */
    public void requestRefresh(String tripId, String flightId, String ownerUuid) {
        TravelFlight f = flights.findById(flightId)
                .filter(x -> x.getTripId().equals(tripId) && x.getOwnerUuid().equals(ownerUuid))
                .orElseThrow(() -> new IllegalArgumentException("Not found"));
        if (inFlight.contains(flightId)) return;
        if (!props.enabled() || !fetchable(f)) throw new IllegalStateException("Not available");
        if (f.getLastAttemptAt() != null && f.getLastAttemptAt().plus(REFRESH_COOLDOWN).isAfter(Instant.now())) {
            throw new IllegalStateException("Just updated");
        }
        if (!inFlight.add(flightId)) return;
        submit(() -> fetch(List.of(f)));
    }

    private void submit(Runnable r) {
        worker.execute(() -> {
            try {
                r.run();
            } catch (RuntimeException e) {
                log.warn("[FlightService] task failed", e);
            }
        });
    }

    @PreDestroy
    void shutdown() { worker.shutdownNow(); }

    // ── Sync with the trip's stops ─────────────────────────────────────────────

    private void syncUpcomingTrips() {
        for (TravelRecord t : trips.findByEndDateGreaterThanEqual(today().toString())) {
            try {
                sync(t);
            } catch (RuntimeException e) {
                log.warn("[FlightService] could not sync trip {}", t.getId(), e);
            }
        }
    }

    void sync(TravelRecord trip) {
        Map<String, Segment> wanted = new LinkedHashMap<>();
        for (Segment s : FlightSegments.of(stops(trip), trip.getStartDate(), trip.getEndDate())) {
            wanted.put(s.key(), s);
        }
        for (TravelFlight f : flights.findByTripId(trip.getId())) {
            Segment s = wanted.remove(f.getFlightNumber() + "|" + f.getFlightDate());
            if (s == null) {
                flights.remove(f.getId());
                continue;
            }
            if (!Objects.equals(s.remindHours(), f.getRemindHours())) flights.setReminder(f.getId(), s.remindHours());
            if (s.dateAssumed() != f.isDateAssumed() || !Objects.equals(s.from(), f.getFromCity())
                    || !Objects.equals(s.to(), f.getToCity())) {
                flights.setSegment(f.getId(), s.dateAssumed(), s.from(), s.to());
            }
        }
        for (Segment s : wanted.values()) {
            if (!upcoming(s.date())) continue;
            TravelFlight f = new TravelFlight();
            f.setId(UUID.randomUUID().toString());
            f.setTripId(trip.getId());
            f.setOwnerUuid(trip.getOwnerUuid());
            f.setFlightNumber(s.number());
            f.setFlightDate(s.date());
            f.setDateAssumed(s.dateAssumed());
            f.setFromCity(s.from());
            f.setToCity(s.to());
            f.setRemindHours(s.remindHours());
            flights.save(f);
        }
    }

    private List<Map<String, Object>> stops(TravelRecord t) {
        if (t.getStopsJson() == null || t.getStopsJson().isBlank()) return List.of();
        try {
            List<Map<String, Object>> l = mapper.readValue(t.getStopsJson(), new TypeReference<>() {});
            return l == null ? List.of() : l;
        } catch (JsonProcessingException e) {
            return List.of();
        }
    }

    // ── Lookups ────────────────────────────────────────────────────────────────

    private void fetchNew(String tripId) {
        fetch(flights.findByTripId(tripId).stream().filter(f -> f.getLastAttemptAt() == null).toList());
    }

    private void fetchNeverTried() {
        fetch(flights.findByFlightDateGreaterThanEqualOrderByFlightDateAsc(today().toString()).stream()
                .filter(f -> f.getLastAttemptAt() == null).toList());
    }

    private void fetch(List<TravelFlight> list) {
        List<TravelFlight> due = props.enabled() ? list.stream().filter(FlightService::fetchable).toList() : List.of();
        due.forEach(f -> inFlight.add(f.getId()));
        try {
            for (TravelFlight f : due) {
                String month = YearMonth.now(ZoneOffset.UTC).toString();
                flights.ensureUsageMonth(month);
                if (flights.spendUnits(month, UNITS_PER_LOOKUP, props.monthlyUnits()) == 0) {
                    log.warn("[FlightService] monthly flight lookup allowance of {} units used up", props.monthlyUnits());
                    return;
                }
                if (!fetchOne(f)) return;
                inFlight.remove(f.getId());
                Thread.sleep(1100);   // the free plan allows one request per second
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } finally {
            list.forEach(f -> inFlight.remove(f.getId()));
        }
    }

    /** False when there's no point trying further flights now (bad key, quota or rate limit). */
    private boolean fetchOne(TravelFlight f) {
        Instant now = Instant.now();
        try {
            Optional<FlightDetails> found =
                    lookup.lookup(f.getFlightNumber(), f.getFlightDate(), f.getFromCity(), f.getToCity());
            if (found.isEmpty()) {
                flights.markNotFound(f.getId(), now);
                return true;
            }
            FlightDetails d = found.get();
            OffsetDateTime dep = FlightLookupClient.parseTime(d.departure().bestTime());
            flights.saveDetails(f.getId(), mapper.writeValueAsString(d), dep == null ? null : dep.toInstant(), now);
            return true;
        } catch (HttpClientErrorException e) {
            int code = e.getStatusCode().value();
            log.warn("[FlightService] lookup of {} returned HTTP {}", f.getFlightNumber(), code);
            if (code == 401 || code == 402 || code == 403 || code == 429) return false;   // not this flight's fault: retry
            flights.markNotFound(f.getId(), now);
            return true;
        } catch (RestClientException | JsonProcessingException e) {
            log.warn("[FlightService] lookup of {} failed: {}", f.getFlightNumber(), e.getMessage());
            flights.markAttempt(f.getId(), now);
            return true;
        }
    }

    /** The earliest calendar date anywhere on Earth, so no still-upcoming flight is missed. */
    static LocalDate today() { return LocalDate.now(ZoneOffset.ofHours(-12)); }

    static boolean upcoming(String date) { return !LocalDate.parse(date).isBefore(today()); }

    /** Goes by date, not the last known departure time: a delayed flight must stay refreshable. */
    static boolean fetchable(TravelFlight f) {
        return upcoming(f.getFlightDate())
                && !LocalDate.parse(f.getFlightDate()).isAfter(today().plusDays(HORIZON_DAYS));
    }

    // ── Reads ──────────────────────────────────────────────────────────────────

    public List<FlightDto> list(String tripId, String ownerUuid) {
        return flights.findByTripIdAndOwnerUuidOrderByFlightDateAsc(tripId, ownerUuid).stream()
                .map(f -> new FlightDto(f.getId(), inFlight.contains(f.getId()), f.getFlightNumber(), f.getFlightDate(), f.isDateAssumed(), f.getStatus(),
                        props.enabled(), details(f), f.getFetchedAt()))
                .toList();
    }

    private FlightDetails details(TravelFlight f) {
        // Enforced on read too, in case the purge hasn't run.
        if (f.getDetailsJson() == null || f.getFetchedAt() == null
                || f.getFetchedAt().isBefore(Instant.now().minus(RETENTION).minus(Duration.ofDays(1)))) return null;
        try {
            return mapper.readValue(f.getDetailsJson(), FlightDetails.class);
        } catch (JsonProcessingException e) {
            return null;
        }
    }

    // ── Reminders ──────────────────────────────────────────────────────────────

    /** Leases the reminders due now. The caller delivers each, then acks; unacked ones are re-leased. */
    public List<ReminderDto> claimReminders() {
        Instant now = Instant.now();
        return flights.findReminderCandidates(now, now.plus(Duration.ofHours(FlightSegments.MAX_REMIND_HOURS))).stream()
                .filter(f -> !f.getDepartureUtc().minus(Duration.ofHours(f.getRemindHours())).isAfter(now))
                .filter(f -> flights.claim(f.getId(), now, now.minus(CLAIM_LEASE)) == 1)
                .map(f -> new ReminderDto(f.getId(), f.getOwnerUuid(), f.getFlightNumber(), f.getFlightDate(),
                        f.getFromCity(), f.getToCity(), f.getDepartureUtc(), details(f)))
                .toList();
    }

    public void ackReminder(String id) { flights.markReminded(id, Instant.now()); }
}
