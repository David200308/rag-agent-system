package com.agentsystem.travel.flight;

import com.agentsystem.travel.flight.FlightDetails.Movement;
import com.fasterxml.jackson.databind.JsonNode;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;

import java.net.URI;
import java.time.Duration;
import java.time.OffsetDateTime;
import java.time.format.DateTimeParseException;
import java.util.Locale;
import java.util.Optional;

/** Looks up one flight by number and local departure date on AeroDataBox, through RapidAPI. */
@Component
public class FlightLookupClient {

    private final RestClient rest;

    public FlightLookupClient(FlightProperties props) {
        SimpleClientHttpRequestFactory http = new SimpleClientHttpRequestFactory();
        http.setConnectTimeout(Duration.ofSeconds(5));
        http.setReadTimeout(Duration.ofSeconds(20));
        this.rest = RestClient.builder()
                .requestFactory(http)
                .baseUrl(props.baseUrl())
                .defaultHeader("x-rapidapi-key", props.apiKey() == null ? "" : props.apiKey())
                .defaultHeader("x-rapidapi-host", URI.create(props.baseUrl()).getHost())
                .build();
    }

    /** Empty when the provider has no such flight; throws RestClientException on any API failure. */
    public Optional<FlightDetails> lookup(String number, String date, String fromCity, String toCity) {
        JsonNode body = rest.get()
                .uri("/flights/number/{n}/{d}?dateLocalRole=Departure", number, date)
                .retrieve().body(JsonNode.class);
        return Optional.ofNullable(pick(body, date, fromCity, toCity)).map(FlightLookupClient::parse);
    }

    /** One number can cover several hops in a day; prefer the one matching the trip's cities. */
    static JsonNode pick(JsonNode flights, String date, String fromCity, String toCity) {
        if (flights == null || !flights.isArray()) return null;
        JsonNode best = null;
        int bestScore = -1;
        for (JsonNode f : flights) {
            String local = text(f.path("departure").path("scheduledTime"), "local");
            if (local != null && !local.startsWith(date)) continue;
            int score = (inCity(f.path("departure"), fromCity) ? 1 : 0) + (inCity(f.path("arrival"), toCity) ? 1 : 0);
            if (score > bestScore) { best = f; bestScore = score; }
        }
        return best;
    }

    private static boolean inCity(JsonNode movement, String city) {
        if (city == null || city.isBlank()) return false;
        String c = city.toLowerCase(Locale.ROOT);
        for (String k : new String[]{"municipalityName", "name", "shortName"}) {
            String v = text(movement.path("airport"), k);
            if (v != null && v.toLowerCase(Locale.ROOT).contains(c)) return true;
        }
        return false;
    }

    static FlightDetails parse(JsonNode f) {
        JsonNode km = f.path("greatCircleDistance").path("km");
        Movement dep = movement(f.path("departure"));
        Movement arr = movement(f.path("arrival"));
        return new FlightDetails(
                text(f, "status"), text(f.path("airline"), "name"), text(f, "codeshareStatus"),
                text(f.path("aircraft"), "model"), text(f.path("aircraft"), "reg"),
                km.isNumber() ? (int) Math.round(km.asDouble()) : null,
                duration(dep, arr), dep, arr);
    }

    private static Movement movement(JsonNode m) {
        JsonNode a = m.path("airport");
        String estimated = time(m, "revisedTime");
        if (estimated == null) estimated = time(m, "predictedTime");
        return new Movement(text(a, "iata"), text(a, "name"), text(a, "municipalityName"),
                text(m, "terminal"), text(m, "gate"), text(m, "checkInDesk"), text(m, "baggageBelt"),
                time(m, "scheduledTime"), estimated);
    }

    /** The provider writes "2026-12-20 16:15+08:00"; normalize to ISO-8601. */
    private static String time(JsonNode m, String key) {
        OffsetDateTime t = parseTime(text(m.path(key), "local"));
        return t == null ? null : t.toString();
    }

    static OffsetDateTime parseTime(String s) {
        if (s == null) return null;
        try {
            return OffsetDateTime.parse(s.trim().replaceFirst(" ", "T"));
        } catch (DateTimeParseException e) {
            return null;
        }
    }

    /** Scheduled block time, so a delay at one end doesn't distort it. */
    private static Integer duration(Movement dep, Movement arr) {
        OffsetDateTime d = parseTime(dep.scheduled()), a = parseTime(arr.scheduled());
        if (d == null || a == null) return null;
        long min = Duration.between(d, a).toMinutes();
        return min > 0 && min < 24 * 60 ? (int) min : null;
    }

    private static String text(JsonNode n, String key) {
        JsonNode v = n.path(key);
        return v.isTextual() && !v.asText().isBlank() ? v.asText() : null;
    }
}
