package com.agentsystem.travel;

import com.agentsystem.config.TravelInnerProperties;
import org.springframework.core.ParameterizedTypeReference;
import org.springframework.http.HttpStatusCode;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;

import java.time.Instant;
import java.util.List;
import java.util.Map;

/**
 * Calls travel-inner's internal REST API on behalf of authenticated users, and on behalf
 * of TravelAgentTool during chat tool-calling. Uses X-Travel-Key authentication — no JWT
 * needed (mirrors StorageClient/FinanceInnerClient).
 *
 * List/expenses/create/update responses are deserialized generically (Object/List<Object>)
 * since TravelController only relays that JSON through — it never inspects those fields.
 * {@link #listChatVisible} is the one exception: TravelAgentTool reads structured fields
 * (title, dates, stops, notes, expenses) to format its own text output, so this client
 * defines a local {@link TravelRecord} record mirroring the wire shape — the same pattern
 * StorageClient uses for its own response records, rather than depending on travel-inner's
 * internal DTO class.
 *
 * A 403 from travel-inner (id not owned by this user) is re-thrown here as
 * {@link SecurityException}; a 404 (id not found) as {@link IllegalArgumentException} —
 * matching what the old in-process TravelServiceImpl used to throw, so TravelController's
 * existing per-endpoint catch blocks don't need to change.
 */
@Component
public class TravelInnerClient {

    private final RestClient restClient;

    public TravelInnerClient(TravelInnerProperties props) {
        this.restClient = RestClient.builder()
                .baseUrl(props.url())
                .defaultHeader("X-Travel-Key", props.serviceKey())
                .defaultStatusHandler(HttpStatusCode::is4xxClientError, (req, res) -> {
                    if (res.getStatusCode().value() == 403) {
                        throw new SecurityException("Not authorised");
                    }
                    if (res.getStatusCode().value() == 404) {
                        throw new IllegalArgumentException("Not found");
                    }
                    if (res.getStatusCode().value() == 409) {
                        throw new IllegalStateException("Conflict");
                    }
                })
                .build();
    }

    private static final ParameterizedTypeReference<List<Object>> LIST_TYPE =
            new ParameterizedTypeReference<>() {};

    /** Mirrors travel-inner's TravelRecordDto wire shape — see class javadoc. */
    public record TravelRecord(
            String id, String ownerUuid, String title, String startDate, String endDate,
            List<Map<String, Object>> stops, List<Map<String, Object>> expenses,
            String notes, boolean allowChat, Instant createdAt, Instant updatedAt) {}

    private static final ParameterizedTypeReference<List<TravelRecord>> CHAT_VISIBLE_TYPE =
            new ParameterizedTypeReference<>() {};

    public List<Object> list(String ownerUuid) {
        return restClient.get()
                .uri("/internal/travel?ownerUuid={o}", ownerUuid)
                .retrieve().body(LIST_TYPE);
    }

    public List<TravelRecord> listChatVisible(String ownerUuid) {
        List<TravelRecord> result = restClient.get()
                .uri("/internal/travel/chat-visible?ownerUuid={o}", ownerUuid)
                .retrieve().body(CHAT_VISIBLE_TYPE);
        return result != null ? result : List.of();
    }

    public List<Object> getExpenses(String id, String ownerUuid) {
        return restClient.get()
                .uri("/internal/travel/{id}/expenses?ownerUuid={o}", id, ownerUuid)
                .retrieve().body(LIST_TYPE);
    }

    public Object create(String ownerUuid, Map<String, Object> body) {
        return restClient.post()
                .uri("/internal/travel?ownerUuid={o}", ownerUuid)
                .body(body).retrieve().body(Object.class);
    }

    public Object update(String id, String ownerUuid, Map<String, Object> body) {
        return restClient.put()
                .uri("/internal/travel/{id}?ownerUuid={o}", id, ownerUuid)
                .body(body).retrieve().body(Object.class);
    }

    public void delete(String id, String ownerUuid) {
        restClient.delete()
                .uri("/internal/travel/{id}?ownerUuid={o}", id, ownerUuid)
                .retrieve().toBodilessEntity();
    }

    // ── Trip files (metadata only; bytes live in storage-inner) ─────────────────
    // Never used by TravelAgentTool — trip files are deliberately invisible to chat.

    /** Mirrors travel-inner's TravelFileDto. {@code objectId} must never be sent to the browser. */
    public record TravelFile(
            String id, String tripId, String objectId, String filename, String category,
            String contentType, long sizeBytes, Instant createdAt) {}

    private static final ParameterizedTypeReference<List<TravelFile>> FILE_LIST_TYPE =
            new ParameterizedTypeReference<>() {};
    private static final ParameterizedTypeReference<List<String>> STRING_LIST_TYPE =
            new ParameterizedTypeReference<>() {};

    public List<TravelFile> listFiles(String tripId, String ownerUuid) {
        List<TravelFile> r = restClient.get()
                .uri("/internal/travel/{t}/files?ownerUuid={o}", tripId, ownerUuid)
                .retrieve().body(FILE_LIST_TYPE);
        return r != null ? r : List.of();
    }

    public TravelFile getFile(String tripId, String fileId, String ownerUuid) {
        return restClient.get()
                .uri("/internal/travel/{t}/files/{f}?ownerUuid={o}", tripId, fileId, ownerUuid)
                .retrieve().body(TravelFile.class);
    }

    public TravelFile createFile(String tripId, String ownerUuid, Map<String, Object> body) {
        return restClient.post()
                .uri("/internal/travel/{t}/files?ownerUuid={o}", tripId, ownerUuid)
                .body(body).retrieve().body(TravelFile.class);
    }

    public TravelFile updateFile(String tripId, String fileId, String ownerUuid, Map<String, Object> body) {
        return restClient.patch()
                .uri("/internal/travel/{t}/files/{f}?ownerUuid={o}", tripId, fileId, ownerUuid)
                .body(body).retrieve().body(TravelFile.class);
    }

    public TravelFile deleteFile(String tripId, String fileId, String ownerUuid) {
        return restClient.delete()
                .uri("/internal/travel/{t}/files/{f}?ownerUuid={o}", tripId, fileId, ownerUuid)
                .retrieve().body(TravelFile.class);
    }

    public List<String> fileCategories(String ownerUuid) {
        List<String> r = restClient.get()
                .uri("/internal/travel/file-categories?ownerUuid={o}", ownerUuid)
                .retrieve().body(STRING_LIST_TYPE);
        return r != null ? r : List.of();
    }

    // ── Trip memories (photo album; metadata only) ─────────────────────────────
    // Never used by TravelAgentTool — memories are deliberately invisible to chat.

    /** Mirrors travel-inner's TravelMemoryDto. The *ObjectId fields must never reach the browser. */
    public record TravelMemory(
            String id, String tripId,
            String originalObjectId, String originalFilename, String originalContentType, long originalSize,
            String thumbObjectId, String previewObjectId, String videoObjectId, Long videoSize,
            Integer width, Integer height,
            String caption, String location, String takenDate, String takenTime,
            Instant createdAt) {}

    private static final ParameterizedTypeReference<List<TravelMemory>> MEMORY_LIST_TYPE =
            new ParameterizedTypeReference<>() {};

    public List<TravelMemory> listMemories(String tripId, String ownerUuid) {
        List<TravelMemory> r = restClient.get()
                .uri("/internal/travel/{t}/memories?ownerUuid={o}", tripId, ownerUuid)
                .retrieve().body(MEMORY_LIST_TYPE);
        return r != null ? r : List.of();
    }

    public TravelMemory getMemory(String tripId, String memoryId, String ownerUuid) {
        return restClient.get()
                .uri("/internal/travel/{t}/memories/{m}?ownerUuid={o}", tripId, memoryId, ownerUuid)
                .retrieve().body(TravelMemory.class);
    }

    public TravelMemory createMemory(String tripId, String ownerUuid, Map<String, Object> body) {
        return restClient.post()
                .uri("/internal/travel/{t}/memories?ownerUuid={o}", tripId, ownerUuid)
                .body(body).retrieve().body(TravelMemory.class);
    }

    public TravelMemory updateMemory(String tripId, String memoryId, String ownerUuid, Map<String, Object> body) {
        return restClient.patch()
                .uri("/internal/travel/{t}/memories/{m}?ownerUuid={o}", tripId, memoryId, ownerUuid)
                .body(body).retrieve().body(TravelMemory.class);
    }

    public TravelMemory deleteMemory(String tripId, String memoryId, String ownerUuid) {
        return restClient.delete()
                .uri("/internal/travel/{t}/memories/{m}?ownerUuid={o}", tripId, memoryId, ownerUuid)
                .retrieve().body(TravelMemory.class);
    }

    // ── Flights ────────────────────────────────────────────────────────────────

    public List<Object> listFlights(String tripId, String ownerUuid) {
        List<Object> r = restClient.get()
                .uri("/internal/travel/{t}/flights?ownerUuid={o}", tripId, ownerUuid)
                .retrieve().body(LIST_TYPE);
        return r != null ? r : List.of();
    }

    /** IllegalArgumentException = no such flight; IllegalStateException = refresh refused for now. */
    public void refreshFlight(String tripId, String flightId, String ownerUuid) {
        restClient.post()
                .uri("/internal/travel/{t}/flights/{f}/refresh?ownerUuid={o}", tripId, flightId, ownerUuid)
                .retrieve().toBodilessEntity();
    }

    /** Mirrors travel-inner's FlightService.ReminderDto; details fields may all be null. */
    public record FlightReminder(String id, String ownerUuid, String flightNumber, String flightDate,
                                 String fromCity, String toCity, Instant departureUtc, FlightDetails details) {}
    public record FlightDetails(String status, String airline, String aircraftModel,
                                FlightMovement departure, FlightMovement arrival) {}
    public record FlightMovement(String iata, String airport, String terminal, String gate,
                                 String checkInDesk, String scheduled, String estimated) {}

    private static final ParameterizedTypeReference<List<FlightReminder>> REMINDER_LIST_TYPE =
            new ParameterizedTypeReference<>() {};

    /** Leases the flight reminders that are due; each must be acked once delivered. */
    public List<FlightReminder> claimFlightReminders() {
        List<FlightReminder> r = restClient.post()
                .uri("/internal/travel/flight-reminders/claim")
                .retrieve().body(REMINDER_LIST_TYPE);
        return r != null ? r : List.of();
    }

    public void ackFlightReminder(String id) {
        restClient.post().uri("/internal/travel/flight-reminders/{id}/ack", id)
                .retrieve().toBodilessEntity();
    }

    // ── Trip sharing ───────────────────────────────────────────────────────────
    // Never used by TravelAgentTool — a grantee's chat never sees trips shared with them.

    /** Mirrors travel-inner's TravelAccessDto. role is OWNER, READ or WRITE. */
    public record TripAccess(String tripId, String ownerUuid, String role,
                             boolean expense, boolean memories, boolean files) {
        public boolean isOwner()  { return "OWNER".equals(role); }
        public boolean canWrite() { return isOwner() || "WRITE".equals(role); }
    }

    /** Mirrors travel-inner's TravelShareDto. */
    public record TripShare(String id, String tripId, String granteeEmail, String permission,
                            boolean expense, boolean memories, boolean files,
                            Instant createdAt, Instant updatedAt) {}

    private static final ParameterizedTypeReference<List<TripShare>> SHARE_LIST_TYPE =
            new ParameterizedTypeReference<>() {};

    /** Throws IllegalArgumentException when the user has no access to the trip (or it doesn't exist). */
    public TripAccess access(String tripId, String userUuid) {
        return restClient.get()
                .uri("/internal/travel/{t}/access?userUuid={u}", tripId, userUuid)
                .retrieve().body(TripAccess.class);
    }

    public List<Object> sharedWith(String userUuid) {
        List<Object> r = restClient.get()
                .uri("/internal/travel/shared-with?userUuid={u}", userUuid)
                .retrieve().body(LIST_TYPE);
        return r != null ? r : List.of();
    }

    public void leave(String tripId, String userUuid) {
        restClient.delete()
                .uri("/internal/travel/{t}/membership?userUuid={u}", tripId, userUuid)
                .retrieve().toBodilessEntity();
    }

    public List<TripShare> listShares(String tripId, String ownerUuid) {
        List<TripShare> r = restClient.get()
                .uri("/internal/travel/{t}/shares?ownerUuid={o}", tripId, ownerUuid)
                .retrieve().body(SHARE_LIST_TYPE);
        return r != null ? r : List.of();
    }

    public TripShare upsertShare(String tripId, String ownerUuid, Map<String, Object> body) {
        return restClient.post()
                .uri("/internal/travel/{t}/shares?ownerUuid={o}", tripId, ownerUuid)
                .body(body).retrieve().body(TripShare.class);
    }

    public TripShare updateShare(String tripId, String shareId, String ownerUuid, Map<String, Object> body) {
        return restClient.patch()
                .uri("/internal/travel/{t}/shares/{s}?ownerUuid={o}", tripId, shareId, ownerUuid)
                .body(body).retrieve().body(TripShare.class);
    }

    public void deleteShare(String tripId, String shareId, String ownerUuid) {
        restClient.delete()
                .uri("/internal/travel/{t}/shares/{s}?ownerUuid={o}", tripId, shareId, ownerUuid)
                .retrieve().toBodilessEntity();
    }
}
