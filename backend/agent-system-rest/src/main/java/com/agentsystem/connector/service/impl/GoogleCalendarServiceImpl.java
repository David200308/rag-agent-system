package com.agentsystem.connector.service.impl;

import com.agentsystem.connector.service.GoogleCalendarService;

import com.agentsystem.connector.service.ConnectorTokenStore;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClient;

import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;

/**
 * Google Calendar integration — list events and create new events using the
 * stored Google OAuth token (same token as Docs/Sheets/Slides, provider="google").
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class GoogleCalendarServiceImpl implements GoogleCalendarService {

    private static final String CALENDAR_BASE  = "https://www.googleapis.com/calendar/v3/calendars/primary";

    private final ConnectorTokenStore      tokenStore;
    private final RestClient.Builder       restClientBuilder;

    // ── Public API ────────────────────────────────────────────────────────────

    /** List upcoming events from the user's primary calendar. */
    @Override
    public String listEvents(String ownerUuid, String orgId, int maxResults) {
        String uuid = ownerUuid != null ? ownerUuid : "";
        String token = resolveAccessToken(uuid, orgId);

        String timeMin = java.time.Instant.now().toString(); // RFC 3339
        EventListResponse resp = restClientBuilder.build()
                .get()
                .uri(CALENDAR_BASE + "/events?maxResults=" + maxResults
                        + "&singleEvents=true&orderBy=startTime&timeMin=" + timeMin)
                .header("Authorization", "Bearer " + token)
                .retrieve()
                .body(EventListResponse.class);

        if (resp == null || resp.items() == null || resp.items().isEmpty()) {
            return "No upcoming events found in your Google Calendar.";
        }

        String events = resp.items().stream().map(e -> {
            String start = e.start() != null
                    ? (e.start().dateTime() != null ? e.start().dateTime() : e.start().date())
                    : "unknown time";
            return "- " + e.summary() + " at " + start
                    + (e.location() != null ? " (" + e.location() + ")" : "");
        }).collect(Collectors.joining("\n"));

        log.info("[GoogleCalendarService] Listed {} events for {}", resp.items().size(), uuid);
        return "Upcoming events:\n" + events;
    }

    /** Create a new event on the user's primary calendar. */
    @Override
    public String createEvent(String ownerUuid, String orgId,
                              String title, String startDateTime, String endDateTime,
                              String description, String location) {
        String uuid = ownerUuid != null ? ownerUuid : "";
        String token = resolveAccessToken(uuid, orgId);

        Map<String, Object> body = new HashMap<>();
        body.put("summary", title);
        if (description != null && !description.isBlank()) body.put("description", description);
        if (location    != null && !location.isBlank())    body.put("location", location);
        body.put("start", Map.of("dateTime", startDateTime, "timeZone", "UTC"));
        body.put("end",   Map.of("dateTime", endDateTime,   "timeZone", "UTC"));

        EventItem created = restClientBuilder.build()
                .post()
                .uri(CALENDAR_BASE + "/events")
                .contentType(MediaType.APPLICATION_JSON)
                .header("Authorization", "Bearer " + token)
                .body(body)
                .retrieve()
                .body(EventItem.class);

        String htmlLink = created != null ? created.htmlLink() : null;
        log.info("[GoogleCalendarService] Created event '{}' for {}", title, uuid);
        return htmlLink != null
                ? "Event created: " + title + ". View it at: " + htmlLink
                : "Event '" + title + "' created successfully.";
    }

    /** Returns true if the user has a valid Google token (shared with Docs/Sheets/Slides). */
    @Override
    public boolean isConnected(String ownerUuid, String orgId) {
        String uuid = ownerUuid != null ? ownerUuid : "";
        return tokenStore.findValid("google", uuid, orgId).isPresent();
    }

    // ── Token management ──────────────────────────────────────────────────────

    /** Valid (unexpired) access token from Redis → MySQL; tokens are never refreshed. */
    private String resolveAccessToken(String uuid, String orgId) {
        return tokenStore.requireGoogleAccessToken(uuid, orgId);
    }

    // ── Response DTOs ─────────────────────────────────────────────────────────

    @JsonIgnoreProperties(ignoreUnknown = true)
    record EventListResponse(List<EventItem> items) {}

    @JsonIgnoreProperties(ignoreUnknown = true)
    record EventItem(
            String summary,
            String location,
            @JsonProperty("htmlLink") String htmlLink,
            EventDateTime start,
            EventDateTime end
    ) {}

    @JsonIgnoreProperties(ignoreUnknown = true)
    record EventDateTime(
            String dateTime,
            String date
    ) {}
}
