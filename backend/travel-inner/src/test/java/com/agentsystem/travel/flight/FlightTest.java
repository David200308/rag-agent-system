package com.agentsystem.travel.flight;

import com.agentsystem.travel.entity.TravelRecord;
import com.agentsystem.travel.repository.TravelRecordRepository;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.http.HttpStatus;
import org.springframework.web.client.HttpClientErrorException;

import java.time.*;
import java.util.*;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
class FlightTest {

    @Mock TravelFlightRepository flights;
    @Mock TravelRecordRepository trips;
    @Mock FlightLookupClient lookup;

    private final ObjectMapper mapper = new ObjectMapper();
    private final String soon = LocalDate.now(ZoneOffset.UTC).plusDays(3).toString();
    private final String past = LocalDate.now(ZoneOffset.UTC).minusDays(5).toString();

    private FlightService service(String key) {
        return new FlightService(flights, trips, lookup, new FlightProperties(key, "http://x", 380), mapper);
    }

    private TravelRecord trip(String start, String end, String stops) {
        TravelRecord t = new TravelRecord();
        t.setId("t"); t.setOwnerUuid("o"); t.setStartDate(start); t.setEndDate(end); t.setStopsJson(stops);
        return t;
    }

    private TravelFlight flight(String date) {
        TravelFlight f = new TravelFlight();
        f.setId("f"); f.setTripId("t"); f.setOwnerUuid("o"); f.setFlightNumber("CX1"); f.setFlightDate(date);
        return f;
    }

    private static Map<String, Object> plane(String city, String number, String date) {
        Map<String, Object> m = new HashMap<>(Map.of("city", city, "transport", "PLANE", "flightNumber", number));
        if (date != null) m.put("flightDate", date);
        return m;
    }

    // ── Segments ──

    @Test
    void segments_coverTransfersWithTheirOwnDatesAndReminders() {
        Map<String, Object> dest = plane("London", "qr 819", "2030-01-01");
        dest.put("flightRemindHours", 24);
        dest.put("transfers", List.of(Map.of("city", "Doha", "flightNumber", "QR115", "flightDate", "2030-01-02")));
        var s = FlightSegments.of(List.of(Map.of("city", "Hong Kong"), dest), "2030-01-01", "2030-01-09");
        assertThat(s).containsExactly(
                new FlightSegments.Segment("QR819", "2030-01-01", false, "Hong Kong", "Doha", 24),
                new FlightSegments.Segment("QR115", "2030-01-02", false, "Doha", "London", null));
    }

    @Test
    void segments_assumeDatesOnlyForOutboundAndReturn() {
        var s = FlightSegments.of(List.of(Map.of("city", "A"), plane("B", "AA1", null), plane("C", "AA2", null),
                plane("A", "AA3", null)), "2030-01-01", "2030-01-09");
        assertThat(s).extracting(FlightSegments.Segment::key).containsExactly("AA1|2030-01-01", "AA3|2030-01-09");
        assertThat(s).allMatch(FlightSegments.Segment::dateAssumed);
    }

    @Test
    void segments_ignoreBadNumbersAndNonFlights() {
        assertThat(FlightSegments.normalize("../../x")).isNull();
        assertThat(FlightSegments.normalize("7C-1101")).isEqualTo("7C1101");
        var train = new HashMap<>(plane("B", "AA1", "2030-01-01"));
        train.put("transport", "TRAIN");
        assertThat(FlightSegments.of(List.of(Map.of("city", "A"), train), "2030-01-01", "2030-01-02")).isEmpty();
    }

    // ── Provider response ──

    @Test
    void parse_readsProviderFormatAndPicksMatchingHop() throws Exception {
        var json = mapper.readTree("""
            [{"departure":{"airport":{"name":"Sydney","iata":"SYD"},"scheduledTime":{"utc":"2030-01-01 01:00Z","local":"2030-01-01 12:00+11:00"}},"arrival":{"airport":{"name":"X"}}},
             {"status":"Expected","codeshareStatus":"IsOperator","greatCircleDistance":{"km":2871.6},
              "airline":{"name":"Cathay Pacific"},"aircraft":{"model":"Airbus A350-900"},
              "departure":{"airport":{"name":"Hong Kong","municipalityName":"Hong Kong","iata":"HKG"},"terminal":"1","gate":"23",
                "scheduledTime":{"utc":"2030-01-01 01:00Z","local":"2030-01-01 09:00+08:00"},
                "revisedTime":{"utc":"2030-01-01 02:00Z","local":"2030-01-01 10:00+08:00"}},
              "arrival":{"airport":{"name":"Tokyo Narita","iata":"NRT"},"scheduledTime":{"utc":"2030-01-01 05:30Z","local":"2030-01-01 14:30+09:00"}}}]""");
        FlightDetails d = FlightLookupClient.parse(FlightLookupClient.pick(json, "2030-01-01", "Hong Kong", "Tokyo"));
        assertThat(d.departure().iata()).isEqualTo("HKG");
        assertThat(d.departure().gate()).isEqualTo("23");
        assertThat(d.departure().bestTime()).isEqualTo("2030-01-01T10:00+08:00");
        assertThat(d.distanceKm()).isEqualTo(2872);
        assertThat(d.durationMinutes()).isEqualTo(270);
        assertThat(d.arrival().gate()).isNull();
        assertThat(FlightLookupClient.pick(json, "2030-01-02", null, null)).isNull();
        assertThat(FlightLookupClient.pick(null, "2030-01-02", null, null)).isNull();
    }

    // ── Sync ──

    @Test
    void sync_addsOnlyUpcomingFlights() {
        when(flights.findByTripId("t")).thenReturn(List.of());
        service("k").sync(trip(past, soon, """
            [{"city":"A"},{"city":"B","transport":"PLANE","flightNumber":"CX1","flightDate":"%s"},
             {"city":"A","transport":"PLANE","flightNumber":"CX2","flightDate":"%s"}]""".formatted(past, soon)));
        ArgumentCaptor<TravelFlight> c = ArgumentCaptor.forClass(TravelFlight.class);
        verify(flights).save(c.capture());
        assertThat(c.getValue().getFlightNumber()).isEqualTo("CX2");
    }

    @Test
    void sync_removesDroppedFlightsAndUpdatesReminder() {
        TravelFlight kept = flight(soon), gone = flight(soon);
        kept.setFromCity("A"); kept.setToCity("B");
        gone.setId("g"); gone.setFlightNumber("CX9");
        when(flights.findByTripId("t")).thenReturn(List.of(kept, gone));
        service("k").sync(trip(soon, soon, """
            [{"city":"A"},{"city":"B","transport":"PLANE","flightNumber":"CX1","flightDate":"%s","flightRemindHours":3}]""".formatted(soon)));
        verify(flights).remove("g");
        verify(flights).setReminder("f", 3);
        verify(flights, never()).save(any());
    }

    // ── Lookups ──

    private void changed(FlightService s) {
        when(trips.findById("t")).thenReturn(Optional.of(trip(soon, soon, "[]")));
        s.onStopsChanged(new TripStopsChanged("t"));
    }

    @Test
    void newUpcomingFlightIsFetchedOnce_pastAndAlreadyTriedAreNot() {
        TravelFlight fresh = flight(soon), old = flight(past), tried = flight(soon);
        fresh.setId("fresh"); old.setId("old"); tried.setId("tried"); tried.setLastAttemptAt(Instant.now());
        when(flights.findByTripId("t")).thenReturn(List.of()).thenReturn(List.of(fresh, old, tried));
        when(flights.spendUnits(any(), eq(2), eq(380))).thenReturn(1);
        when(lookup.lookup(any(), any(), any(), any())).thenReturn(Optional.empty());
        changed(service("k"));
        verify(flights, timeout(2000)).markNotFound(eq("fresh"), any());
        verify(lookup, after(1500).times(1)).lookup(any(), any(), any(), any());
    }

    @Test
    void noKeyOrNoQuotaMeansNoLookup() {
        when(flights.findByTripId("t")).thenReturn(List.of()).thenReturn(List.of(flight(soon)));
        lenient().when(flights.spendUnits(any(), anyInt(), anyInt())).thenReturn(0);
        changed(service("k"));
        verify(flights, timeout(2000)).spendUnits(any(), anyInt(), anyInt());
        verify(lookup, after(200).never()).lookup(any(), any(), any(), any());
        clearInvocations(flights);
        changed(service(""));
        verify(flights, after(300).never()).spendUnits(any(), anyInt(), anyInt());
    }

    @Test
    void rateLimitLeavesFlightToBeRetried() {
        when(flights.findByTripId("t")).thenReturn(List.of()).thenReturn(List.of(flight(soon)));
        when(flights.spendUnits(any(), anyInt(), anyInt())).thenReturn(1);
        when(lookup.lookup(any(), any(), any(), any())).thenThrow(new HttpClientErrorException(HttpStatus.TOO_MANY_REQUESTS));
        changed(service("k"));
        verify(lookup, timeout(2000)).lookup(any(), any(), any(), any());
        verify(flights, after(200).never()).markNotFound(any(), any());
    }

    private TravelFlight tried(Duration ago) {
        TravelFlight f = flight(soon);
        f.setLastAttemptAt(Instant.now().minus(ago));
        when(flights.findById("f")).thenReturn(Optional.of(f));
        return f;
    }

    @Test
    void refreshRunsInBackgroundAndShowsAsRefreshingUntilDone() throws Exception {
        TravelFlight f = tried(Duration.ofHours(1));
        var release = new java.util.concurrent.CountDownLatch(1);
        when(flights.spendUnits(any(), eq(2), eq(380))).thenReturn(1);
        when(flights.findByTripIdAndOwnerUuidOrderByFlightDateAsc("t", "o")).thenReturn(List.of(f));
        when(lookup.lookup(any(), any(), any(), any())).thenAnswer(i -> { release.await(); return Optional.empty(); });
        FlightService s = service("k");
        s.requestRefresh("t", "f", "o");
        s.requestRefresh("t", "f", "o");   // double click
        assertThat(s.list("t", "o").get(0).refreshing()).isTrue();
        release.countDown();
        verify(flights, timeout(2000)).markNotFound(eq("f"), any());
        Thread.sleep(200);
        assertThat(s.list("t", "o").get(0).refreshing()).isFalse();
        verify(lookup, times(1)).lookup(any(), any(), any(), any());
    }

    @Test
    void refreshIsRefusedTooSoonForPastFlightsAndForOtherPeoplesTrips() {
        FlightService s = service("k");
        TravelFlight f = tried(Duration.ofMinutes(1));
        assertThatThrownBy(() -> s.requestRefresh("t", "f", "o")).isInstanceOf(IllegalStateException.class);
        assertThatThrownBy(() -> s.requestRefresh("t", "f", "x")).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> s.requestRefresh("z", "f", "o")).isInstanceOf(IllegalArgumentException.class);
        f.setLastAttemptAt(null);
        f.setFlightDate(past);
        assertThatThrownBy(() -> s.requestRefresh("t", "f", "o")).isInstanceOf(IllegalStateException.class);
        verifyNoInteractions(lookup);
    }

    @Test
    void delayedFlightPastItsKnownDepartureCanStillRefresh() {
        TravelFlight f = flight(LocalDate.now(ZoneOffset.UTC).toString());
        f.setDepartureUtc(Instant.now().minusSeconds(600));
        assertThat(FlightService.fetchable(f)).isTrue();
    }

    // ── Reminders ──

    @Test
    void remindersFireOnlyInsideTheirWindowAndOnlyWhenClaimed() {
        TravelFlight due = flight(soon), early = flight(soon), taken = flight(soon);
        Instant dep = Instant.now().plus(Duration.ofHours(5));
        due.setId("due"); due.setRemindHours(6); due.setDepartureUtc(dep);
        early.setId("early"); early.setRemindHours(4); early.setDepartureUtc(dep);
        taken.setId("taken"); taken.setRemindHours(6); taken.setDepartureUtc(dep);
        when(flights.findReminderCandidates(any(), any())).thenReturn(List.of(due, early, taken));
        when(flights.claim(eq("due"), any(), any())).thenReturn(1);
        when(flights.claim(eq("taken"), any(), any())).thenReturn(0);
        assertThat(service("k").claimReminders()).extracting(FlightService.ReminderDto::id).containsExactly("due");
    }
}
