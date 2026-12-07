package com.agentsystem.travel.controller;

import com.agentsystem.storage.StorageClient;
import com.agentsystem.travel.MediaSignature;
import com.agentsystem.travel.MediaSignature.PhotoFormat;
import com.agentsystem.travel.TravelAccessService;
import com.agentsystem.travel.TravelAccessService.Section;
import com.agentsystem.travel.TravelInnerClient;
import com.agentsystem.travel.TravelInnerClient.TravelMemory;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.servlet.http.HttpServletRequest;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.client.RestClientException;
import org.springframework.web.multipart.MultipartFile;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Photo memories for a trip (album). Metadata in travel-inner; bytes in storage-inner under
 * entity type {@value #ENTITY_TYPE}. Each memory has:
 * <ul>
 *   <li>the <b>original</b> as uploaded (JPEG/PNG/HEIC/HEIF/RAW incl. DNG, ≤ 8 MB) — only
 *       ever served back as an {@code application/octet-stream} attachment;</li>
 *   <li>a <b>thumb</b> and <b>preview</b> JPEG generated in the user's browser (the server
 *       never decodes untrusted image data, and the canvas re-encode drops EXIF/GPS);</li>
 *   <li>an optional Live Photo <b>video</b> (.mov, ≤ 8 MB).</li>
 * </ul>
 * The thumb/preview/video are sent as separate requests so no single request exceeds the
 * frontend proxy's 10 MB body limit.
 *
 * <p>Same security model as {@link TravelFileController}: owner, or a user the Memories
 * section was shared with (writes need WRITE permission); 404 for anything else, magic-byte validation of every part, objects re-checked in storage-inner before
 * streaming, nosniff + sandbox CSP on every response, and never readable by the chat agent.
 */
@Slf4j
@RestController
@RequestMapping("/api/v1/travel/{tripId}/memories")
@RequiredArgsConstructor
@Tag(name = "Travel memories", description = "Trip photo album (owner-only, not visible to chat)")
public class TravelMemoryController {

    public static final String ENTITY_TYPE = "TRAVEL_MEMORY";
    public static final long MAX_ORIGINAL = 8L * 1024 * 1024;
    public static final long MAX_VIDEO    = 8L * 1024 * 1024;
    static final long MAX_THUMB   = 512L * 1024;
    static final long MAX_PREVIEW = 3L * 1024 * 1024;
    static final int  MAX_PER_TRIP = 500;

    private static final Set<String> USER_FIELDS = Set.of("caption", "location", "takenDate", "takenTime");
    private static final String ERROR = "error";

    private final TravelInnerClient client;
    private final StorageClient     storage;
    private final TravelAccessService access;

    /** What the browser sees — no storage object ids. */
    public record MemoryView(
            String id, String tripId, String filename, String format, long sizeBytes,
            boolean hasThumb, boolean hasPreview, boolean live, Long videoSize,
            Integer width, Integer height,
            String caption, String location, String takenDate, String takenTime, Instant createdAt) {

        static MemoryView of(TravelMemory m) {
            return new MemoryView(m.id(), m.tripId(), m.originalFilename(),
                    PhotoFormat.fromContentType(m.originalContentType()).wire, m.originalSize(),
                    m.thumbObjectId() != null, m.previewObjectId() != null, m.videoObjectId() != null,
                    m.videoSize(), m.width(), m.height(),
                    m.caption(), m.location(), m.takenDate(), m.takenTime(), m.createdAt());
        }
    }

    /** A validated upload part, or the error response explaining why it was rejected. */
    private record Part(byte[] bytes, ResponseEntity<Map<String, String>> error) {
        static Part ok(byte[] b) { return new Part(b, null); }
        static Part fail(int status, String msg) { return new Part(null, ResponseEntity.status(status).body(Map.of(ERROR, msg))); }
    }

    // ── list / create ────────────────────────────────────────────────────────

    @GetMapping
    @Operation(summary = "List a trip's photo memories")
    public ResponseEntity<?> list(@PathVariable String tripId, HttpServletRequest req) {
        String user = owner(req);
        if (user == null) return ResponseEntity.status(401).build();
        String owner = access.actingOwner(tripId, user, Section.MEMORIES, false);
        if (owner == null) return ResponseEntity.notFound().build();
        try {
            return ResponseEntity.ok(client.listMemories(tripId, owner).stream().map(MemoryView::of).toList());
        } catch (IllegalArgumentException | SecurityException e) {
            return ResponseEntity.notFound().build();
        } catch (RestClientException e) {
            return unavailable(e);
        }
    }

    @PostMapping(consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @Operation(summary = "Upload a photo (JPEG/PNG/HEIC/HEIF/RAW, max 8 MB) with an optional browser-made JPEG thumb")
    public ResponseEntity<?> create(
            @PathVariable String tripId,
            @RequestParam("original") MultipartFile original,
            @RequestParam(value = "thumb", required = false) MultipartFile thumb,
            @RequestParam(value = "width", required = false) Integer width,
            @RequestParam(value = "height", required = false) Integer height,
            @RequestParam(value = "caption", required = false) String caption,
            @RequestParam(value = "location", required = false) String location,
            @RequestParam(value = "takenDate", required = false) String takenDate,
            @RequestParam(value = "takenTime", required = false) String takenTime,
            HttpServletRequest req) {

        String user = owner(req);
        if (user == null) return ResponseEntity.status(401).build();
        String owner = access.actingOwner(tripId, user, Section.MEMORIES, true);
        if (owner == null) return ResponseEntity.notFound().build();

        String filename = TravelFileController.safeFilename(original.getOriginalFilename());
        if (filename == null) return bad("Invalid filename");
        Part orig = read(original, MAX_ORIGINAL, "Photo exceeds 8 MB limit");
        if (orig.error() != null) return orig.error();
        PhotoFormat format = MediaSignature.detectPhoto(filename, orig.bytes());
        if (format == null) return bad("Only JPEG, PNG, HEIC/HEIF and RAW/DNG photos are allowed");

        Part th = thumb == null || thumb.isEmpty() ? null : read(thumb, MAX_THUMB, "Thumbnail too large");
        if (th != null && th.error() != null) return th.error();
        if (th != null && !MediaSignature.isJpeg(th.bytes())) return bad("Thumbnail must be a JPEG");

        // Ownership + limit before anything is stored.
        try {
            if (client.listMemories(tripId, owner).size() >= MAX_PER_TRIP) {
                return ResponseEntity.status(409).body(Map.of(ERROR, "This trip already has " + MAX_PER_TRIP + " photos"));
            }
        } catch (IllegalArgumentException | SecurityException e) {
            return ResponseEntity.notFound().build();
        } catch (RestClientException e) {
            return unavailable(e);
        }

        List<String> stored = new ArrayList<>();
        try {
            String originalId = store(orig.bytes(), filename, format.contentType, owner, tripId, stored);
            String thumbId = th == null ? null : store(th.bytes(), "thumb.jpg", "image/jpeg", owner, tripId, stored);

            Map<String, Object> body = new HashMap<>();
            body.put("originalObjectId", originalId);
            body.put("originalFilename", filename);
            body.put("originalContentType", format.contentType);
            body.put("originalSize", orig.bytes().length);
            body.put("thumbObjectId", thumbId);
            if (width != null)  body.put("width", width);
            if (height != null) body.put("height", height);
            if (caption != null)   body.put("caption", caption);
            if (location != null)  body.put("location", location);
            if (takenDate != null) body.put("takenDate", takenDate);
            if (takenTime != null) body.put("takenTime", takenTime);

            TravelMemory created = client.createMemory(tripId, owner, body);
            return ResponseEntity.status(201).body(MemoryView.of(created));
        } catch (RuntimeException e) {
            stored.forEach(id -> deleteQuietly(id, owner));   // no orphaned bytes
            if (e instanceof IllegalArgumentException || e instanceof SecurityException) {
                return ResponseEntity.notFound().build();
            }
            if (e instanceof IllegalStateException) return bad("Invalid photo details (check date/time) or limit reached");
            if (e instanceof RestClientException rce) return unavailable(rce);
            throw e;
        }
    }

    // ── preview / live video attachments ─────────────────────────────────────

    @PutMapping(value = "/{memoryId}/preview", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @Operation(summary = "Attach the browser-generated JPEG preview (max 3 MB)")
    public ResponseEntity<?> putPreview(@PathVariable String tripId, @PathVariable String memoryId,
                                        @RequestParam("file") MultipartFile file,
                                        @RequestParam(value = "width", required = false) Integer width,
                                        @RequestParam(value = "height", required = false) Integer height,
                                        HttpServletRequest req) {
        String user = owner(req);
        if (user == null) return ResponseEntity.status(401).build();
        String owner = access.actingOwner(tripId, user, Section.MEMORIES, true);
        if (owner == null) return ResponseEntity.notFound().build();
        Part p = read(file, MAX_PREVIEW, "Preview too large");
        if (p.error() != null) return p.error();
        if (!MediaSignature.isJpeg(p.bytes())) return bad("Preview must be a JPEG");

        Map<String, Object> patch = new HashMap<>();
        if (width != null)  patch.put("width", width);
        if (height != null) patch.put("height", height);
        return attach(tripId, memoryId, owner, p.bytes(), "preview.jpg", "image/jpeg",
                "previewObjectId", patch, TravelMemory::previewObjectId);
    }

    @PutMapping(value = "/{memoryId}/video", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @Operation(summary = "Attach the Live Photo video (.mov, max 8 MB)")
    public ResponseEntity<?> putVideo(@PathVariable String tripId, @PathVariable String memoryId,
                                      @RequestParam("file") MultipartFile file, HttpServletRequest req) {
        String user = owner(req);
        if (user == null) return ResponseEntity.status(401).build();
        String owner = access.actingOwner(tripId, user, Section.MEMORIES, true);
        if (owner == null) return ResponseEntity.notFound().build();
        String name = TravelFileController.safeFilename(file.getOriginalFilename());
        Part p = read(file, MAX_VIDEO, "Live Photo video exceeds 8 MB limit");
        if (p.error() != null) return p.error();
        if (!MediaSignature.isQuickTime(name, p.bytes())) return bad("Live Photo video must be a .mov file");

        Map<String, Object> patch = new HashMap<>();
        patch.put("videoSize", p.bytes().length);
        return attach(tripId, memoryId, owner, p.bytes(), "live.mov", "video/quicktime",
                "videoObjectId", patch, TravelMemory::videoObjectId);
    }

    @DeleteMapping("/{memoryId}/video")
    @Operation(summary = "Remove the Live Photo video (keeps the still photo)")
    public ResponseEntity<?> deleteVideo(@PathVariable String tripId, @PathVariable String memoryId,
                                         HttpServletRequest req) {
        String user = owner(req);
        if (user == null) return ResponseEntity.status(401).build();
        String owner = access.actingOwner(tripId, user, Section.MEMORIES, true);
        if (owner == null) return ResponseEntity.notFound().build();
        try {
            TravelMemory m = client.getMemory(tripId, memoryId, owner);
            if (m == null) return ResponseEntity.notFound().build();
            Map<String, Object> patch = new HashMap<>();
            patch.put("videoObjectId", null);
            TravelMemory updated = client.updateMemory(tripId, memoryId, owner, patch);
            if (m.videoObjectId() != null) deleteQuietly(m.videoObjectId(), owner);
            return ResponseEntity.ok(MemoryView.of(updated));
        } catch (IllegalArgumentException | SecurityException e) {
            return ResponseEntity.notFound().build();
        } catch (RestClientException e) {
            return unavailable(e);
        }
    }

    // ── edit / delete ────────────────────────────────────────────────────────

    @PatchMapping("/{memoryId}")
    @Operation(summary = "Edit caption, location, date (YYYY-MM-DD) or time (HH:mm); blank clears")
    public ResponseEntity<?> update(@PathVariable String tripId, @PathVariable String memoryId,
                                    @RequestBody Map<String, Object> body, HttpServletRequest req) {
        String user = owner(req);
        if (user == null) return ResponseEntity.status(401).build();
        String owner = access.actingOwner(tripId, user, Section.MEMORIES, true);
        if (owner == null) return ResponseEntity.notFound().build();

        // Only user-editable fields pass through — object ids/sizes are set by this controller alone.
        Map<String, Object> patch = new HashMap<>();
        for (String k : USER_FIELDS) {
            if (body.containsKey(k)) {
                Object v = body.get(k);
                patch.put(k, v != null ? v.toString() : null);
            }
        }
        if (patch.isEmpty()) return bad("Nothing to update");
        try {
            return ResponseEntity.ok(MemoryView.of(client.updateMemory(tripId, memoryId, owner, patch)));
        } catch (IllegalArgumentException | SecurityException e) {
            return ResponseEntity.notFound().build();
        } catch (IllegalStateException e) {
            return bad("Invalid date or time");
        } catch (RestClientException e) {
            return unavailable(e);
        }
    }

    @DeleteMapping("/{memoryId}")
    @Operation(summary = "Delete a photo memory and all its stored files")
    public ResponseEntity<?> delete(@PathVariable String tripId, @PathVariable String memoryId,
                                    HttpServletRequest req) {
        String user = owner(req);
        if (user == null) return ResponseEntity.status(401).build();
        String owner = access.actingOwner(tripId, user, Section.MEMORIES, true);
        if (owner == null) return ResponseEntity.notFound().build();
        try {
            TravelMemory removed = client.deleteMemory(tripId, memoryId, owner);
            if (removed != null) objectIds(removed).forEach(id -> deleteQuietly(id, owner));
            return ResponseEntity.noContent().build();
        } catch (IllegalArgumentException | SecurityException e) {
            return ResponseEntity.notFound().build();
        } catch (RestClientException e) {
            return unavailable(e);
        }
    }

    // ── content ──────────────────────────────────────────────────────────────

    @GetMapping("/{memoryId}/{asset:thumb|preview|video|original}")
    @Operation(summary = "Stream a memory asset (owner only)")
    public ResponseEntity<?> asset(@PathVariable String tripId, @PathVariable String memoryId,
                                   @PathVariable String asset, HttpServletRequest req) {
        String user = owner(req);
        if (user == null) return ResponseEntity.status(401).build();
        String owner = access.actingOwner(tripId, user, Section.MEMORIES, false);
        if (owner == null) return ResponseEntity.notFound().build();
        try {
            TravelMemory m = client.getMemory(tripId, memoryId, owner);
            if (m == null) return ResponseEntity.notFound().build();

            String objectId = switch (asset) {
                case "thumb"   -> m.thumbObjectId();
                case "preview" -> m.previewObjectId();
                case "video"   -> m.videoObjectId();
                default        -> m.originalObjectId();
            };
            if (objectId == null) return ResponseEntity.notFound().build();

            // Defence in depth: storage-inner trusts its caller — confirm ownership of the object itself.
            StorageClient.ObjectMetadata obj = storage.getObject(objectId);
            if (obj == null || !owner.equals(obj.ownerUuid())
                    || !ENTITY_TYPE.equals(obj.entityType()) || !tripId.equals(obj.entityId())) {
                return ResponseEntity.notFound().build();
            }
            byte[] bytes = storage.downloadObject(objectId);

            ResponseEntity.BodyBuilder res = ResponseEntity.ok()
                    .header("X-Content-Type-Options", "nosniff")
                    .header("Content-Security-Policy", "sandbox; default-src 'none'")
                    .header("Referrer-Policy", "no-referrer")
                    .header(HttpHeaders.CACHE_CONTROL, "private, max-age=3600");

            return switch (asset) {
                case "thumb", "preview" -> res.contentType(MediaType.IMAGE_JPEG).body(bytes);
                case "video" -> res.contentType(MediaType.parseMediaType("video/quicktime")).body(bytes);
                // Originals (HEIC/RAW/...) are download-only — never rendered by the browser from our origin.
                default -> res.contentType(MediaType.APPLICATION_OCTET_STREAM)
                        .header(HttpHeaders.CONTENT_DISPOSITION, ContentDisposition.attachment()
                                .filename(m.originalFilename(), StandardCharsets.UTF_8).build().toString())
                        .body(bytes);
            };
        } catch (IllegalArgumentException | SecurityException e) {
            return ResponseEntity.notFound().build();
        } catch (RestClientException e) {
            return unavailable(e);
        }
    }

    // ── helpers ──────────────────────────────────────────────────────────────

    /** All storage objects owned by a memory — used for delete cascades. */
    public static List<String> objectIds(TravelMemory m) {
        List<String> ids = new ArrayList<>();
        for (String id : new String[]{m.originalObjectId(), m.thumbObjectId(), m.previewObjectId(), m.videoObjectId()}) {
            if (id != null) ids.add(id);
        }
        return ids;
    }

    private ResponseEntity<?> attach(String tripId, String memoryId, String owner, byte[] bytes,
                                     String name, String contentType, String field,
                                     Map<String, Object> patch,
                                     java.util.function.Function<TravelMemory, String> current) {
        TravelMemory before;
        try {
            before = client.getMemory(tripId, memoryId, owner);
            if (before == null) return ResponseEntity.notFound().build();
        } catch (IllegalArgumentException | SecurityException e) {
            return ResponseEntity.notFound().build();
        } catch (RestClientException e) {
            return unavailable(e);
        }

        String newId;
        try {
            newId = storage.uploadObject(bytes, name, contentType, owner, ENTITY_TYPE, tripId).id();
        } catch (RestClientException e) {
            return unavailable(e);
        }
        patch.put(field, newId);
        try {
            TravelMemory updated = client.updateMemory(tripId, memoryId, owner, patch);
            String old = current.apply(before);
            if (old != null && !old.equals(newId)) deleteQuietly(old, owner);   // replaced
            return ResponseEntity.ok(MemoryView.of(updated));
        } catch (RuntimeException e) {
            deleteQuietly(newId, owner);
            if (e instanceof IllegalArgumentException || e instanceof SecurityException) {
                return ResponseEntity.notFound().build();
            }
            if (e instanceof IllegalStateException) return bad("Invalid dimensions");
            if (e instanceof RestClientException rce) return unavailable(rce);
            throw e;
        }
    }

    private String store(byte[] bytes, String name, String contentType, String owner, String tripId,
                         List<String> stored) {
        String id = storage.uploadObject(bytes, name, contentType, owner, ENTITY_TYPE, tripId).id();
        stored.add(id);
        return id;
    }

    private static Part read(MultipartFile f, long max, String tooBig) {
        if (f == null || f.isEmpty()) return Part.fail(400, "File is empty");
        if (f.getSize() > max) return Part.fail(413, tooBig);
        try {
            byte[] b = f.getBytes();
            return b.length > max ? Part.fail(413, tooBig) : Part.ok(b);
        } catch (IOException e) {
            return Part.fail(400, "Could not read uploaded file");
        }
    }

    private void deleteQuietly(String objectId, String owner) {
        try {
            storage.deleteObject(objectId, owner);
        } catch (RuntimeException e) {
            log.warn("[TravelMemoryController] could not delete stored object {}: {}", objectId, e.getMessage());
        }
    }

    private static String owner(HttpServletRequest req) {
        return (String) req.getAttribute("authenticatedUserUuid");
    }

    private static ResponseEntity<Map<String, String>> bad(String msg) {
        return ResponseEntity.badRequest().body(Map.of(ERROR, msg));
    }

    private static ResponseEntity<?> unavailable(RestClientException e) {
        log.warn("[TravelMemoryController] downstream unavailable: {}", e.getMessage());
        return ResponseEntity.status(503).body(Map.of(ERROR, "Photo storage unavailable"));
    }
}
