package com.agentsystem.travel.controller;

import com.agentsystem.storage.StorageClient;
import com.agentsystem.travel.TravelAccessService;
import com.agentsystem.travel.TravelAccessService.Section;
import com.agentsystem.travel.TravelInnerClient;
import com.agentsystem.travel.TravelInnerClient.TravelFile;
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
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/**
 * Files (tickets, bookings, docs) attached to a trip. Metadata lives in travel-inner, bytes
 * in storage-inner (entity type {@value #ENTITY_TYPE}).
 *
 * <p>Security model:
 * <ul>
 *   <li>Owner, or a user the owner shared the trip's Files section with (writes need WRITE
 *       permission): {@link TravelAccessService} resolves the trip owner to act as, and
 *       everything else gets 404. travel-inner re-scopes every call to that owner, and
 *       content reads re-check the stored object's owner/entity in storage-inner as defence
 *       in depth.</li>
 *   <li>Type allowlist by extension <em>and</em> content: PDFs must carry the {@code %PDF-}
 *       magic, text formats must be valid UTF-8 without NUL bytes. The client-supplied
 *       Content-Type is ignored.</li>
 *   <li>Content is streamed through this service (never a presigned bearer URL), and is
 *       always served as {@code application/pdf} or {@code text/plain} with nosniff, a
 *       sandbox CSP and attachment disposition — so an uploaded HTML file can never be
 *       rendered as a same-origin page. The frontend renders HTML previews inside a
 *       script-less sandboxed iframe.</li>
 *   <li>Not readable by the chat agent: no {@code @Tool} touches this controller,
 *       {@link TravelInnerClient}'s file methods, or the {@value #ENTITY_TYPE} objects, and
 *       the generic image API refuses that entity type.</li>
 * </ul>
 */
@Slf4j
@RestController
@RequestMapping("/api/v1/travel")
@RequiredArgsConstructor
@Tag(name = "Travel files", description = "Files attached to travel records (owner-only, not visible to chat)")
public class TravelFileController {

    public static final String ENTITY_TYPE   = "TRAVEL_FILE";
    public static final long   MAX_FILE_SIZE = 8L * 1024 * 1024;   // 8 MB per file
    static final int MAX_FILES_PER_TRIP = 50;

    private final TravelInnerClient client;
    private final StorageClient     storage;
    private final TravelAccessService access;

    /** What the browser sees — deliberately omits the storage objectId. */
    public record FileView(String id, String tripId, String filename, String category,
                           String fileType, long sizeBytes, Instant createdAt) {
        static FileView of(TravelFile f) {
            return new FileView(f.id(), f.tripId(), f.filename(), f.category(),
                    FileKind.fromContentType(f.contentType()).wire, f.sizeBytes(), f.createdAt());
        }
    }

    enum FileKind {
        PDF("pdf", "application/pdf"),
        HTML("html", "text/html"),
        MARKDOWN("markdown", "text/markdown"),
        TEXT("text", "text/plain");

        final String wire;
        final String contentType;

        FileKind(String wire, String contentType) { this.wire = wire; this.contentType = contentType; }

        static FileKind fromExtension(String filename) {
            int dot = filename.lastIndexOf('.');
            if (dot < 0) return null;
            return switch (filename.substring(dot + 1).toLowerCase(Locale.ROOT)) {
                case "pdf"             -> PDF;
                case "html", "htm"     -> HTML;
                case "md", "markdown"  -> MARKDOWN;
                case "txt"             -> TEXT;
                default                -> null;
            };
        }

        static FileKind fromContentType(String ct) {
            for (FileKind k : values()) if (k.contentType.equals(ct)) return k;
            return TEXT;
        }
    }

    // ── endpoints ────────────────────────────────────────────────────────────

    @GetMapping("/file-categories")
    @Operation(summary = "Distinct category labels the user has used on trip files")
    public ResponseEntity<?> categories(HttpServletRequest req) {
        String owner = owner(req);
        if (owner == null) return ResponseEntity.status(401).build();
        try {
            return ResponseEntity.ok(client.fileCategories(owner));
        } catch (RestClientException e) {
            return unavailable(e);
        }
    }

    @GetMapping("/{tripId}/files")
    @Operation(summary = "List files attached to a trip")
    public ResponseEntity<?> list(@PathVariable String tripId, HttpServletRequest req) {
        String user = owner(req);
        if (user == null) return ResponseEntity.status(401).build();
        String owner = access.actingOwner(tripId, user, Section.FILES, false);
        if (owner == null) return ResponseEntity.notFound().build();
        try {
            return ResponseEntity.ok(client.listFiles(tripId, owner).stream().map(FileView::of).toList());
        } catch (IllegalArgumentException | SecurityException e) {
            return ResponseEntity.notFound().build();
        } catch (RestClientException e) {
            return unavailable(e);
        }
    }

    @PostMapping(value = "/{tripId}/files", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @Operation(summary = "Upload a PDF, HTML, Markdown or TXT file (max 8 MB) to a trip")
    public ResponseEntity<?> upload(
            @PathVariable String tripId,
            @RequestParam("file") MultipartFile file,
            @RequestParam(value = "category", required = false) String category,
            HttpServletRequest req) {

        String user = owner(req);
        if (user == null) return ResponseEntity.status(401).build();
        String owner = access.actingOwner(tripId, user, Section.FILES, true);
        if (owner == null) return ResponseEntity.notFound().build();

        if (file.isEmpty()) return bad("File is empty");
        if (file.getSize() > MAX_FILE_SIZE) {
            return ResponseEntity.status(413).body(Map.of("error", "File exceeds 8 MB limit"));
        }
        String filename = safeFilename(file.getOriginalFilename());
        if (filename == null) return bad("Invalid filename");
        FileKind kind = FileKind.fromExtension(filename);
        if (kind == null) return bad("Only PDF, HTML, Markdown and TXT files are allowed");

        byte[] bytes;
        try {
            bytes = file.getBytes();
        } catch (IOException e) {
            return bad("Could not read uploaded file");
        }
        if (bytes.length > MAX_FILE_SIZE) {
            return ResponseEntity.status(413).body(Map.of("error", "File exceeds 8 MB limit"));
        }
        if (!contentMatches(kind, bytes)) {
            return bad(kind == FileKind.PDF ? "File is not a valid PDF" : "File is not valid UTF-8 text");
        }

        // Ownership + limit check before anything is written to storage.
        try {
            if (client.listFiles(tripId, owner).size() >= MAX_FILES_PER_TRIP) {
                return ResponseEntity.status(409).body(Map.of("error", "This trip already has " + MAX_FILES_PER_TRIP + " files"));
            }
        } catch (IllegalArgumentException | SecurityException e) {
            return ResponseEntity.notFound().build();
        } catch (RestClientException e) {
            return unavailable(e);
        }

        StorageClient.UploadResult stored;
        try {
            stored = storage.uploadObject(bytes, filename, kind.contentType, owner, ENTITY_TYPE, tripId);
        } catch (RestClientException e) {
            return unavailable(e);
        }

        Map<String, Object> body = new HashMap<>();
        body.put("objectId", stored.id());
        body.put("filename", filename);
        body.put("contentType", kind.contentType);
        body.put("sizeBytes", bytes.length);
        body.put("category", category);
        try {
            TravelFile created = client.createFile(tripId, owner, body);
            return ResponseEntity.status(201).body(FileView.of(created));
        } catch (RuntimeException e) {
            // Don't leave orphaned bytes in storage if metadata couldn't be written.
            deleteObjectQuietly(stored.id(), owner);
            if (e instanceof IllegalArgumentException || e instanceof SecurityException) {
                return ResponseEntity.notFound().build();
            }
            if (e instanceof IllegalStateException) {
                return ResponseEntity.status(409).body(Map.of("error", "File limit reached"));
            }
            log.warn("[TravelFileController] metadata write failed: {}", e.getMessage());
            return ResponseEntity.status(503).body(Map.of("error", "Travel service unavailable"));
        }
    }

    @GetMapping("/{tripId}/files/{fileId}/content")
    @Operation(summary = "Raw file bytes (owner only); always served as PDF or plain text")
    public ResponseEntity<?> content(@PathVariable String tripId, @PathVariable String fileId,
                                     HttpServletRequest req) {
        String user = owner(req);
        if (user == null) return ResponseEntity.status(401).build();
        String owner = access.actingOwner(tripId, user, Section.FILES, false);
        if (owner == null) return ResponseEntity.notFound().build();
        try {
            TravelFile f = client.getFile(tripId, fileId, owner);
            if (f == null) return ResponseEntity.notFound().build();

            // Defence in depth: storage-inner trusts its caller, so confirm the object really
            // is this user's file for this trip before streaming it.
            StorageClient.ObjectMetadata obj = storage.getObject(f.objectId());
            if (obj == null || !owner.equals(obj.ownerUuid())
                    || !ENTITY_TYPE.equals(obj.entityType()) || !tripId.equals(obj.entityId())) {
                return ResponseEntity.notFound().build();
            }
            byte[] bytes = storage.downloadObject(f.objectId());

            FileKind kind = FileKind.fromContentType(f.contentType());
            MediaType served = kind == FileKind.PDF
                    ? MediaType.APPLICATION_PDF
                    : new MediaType("text", "plain", StandardCharsets.UTF_8);

            return ResponseEntity.ok()
                    .contentType(served)
                    .header(HttpHeaders.CONTENT_DISPOSITION, ContentDisposition.attachment()
                            .filename(f.filename(), StandardCharsets.UTF_8).build().toString())
                    .header("X-Content-Type-Options", "nosniff")
                    .header("Content-Security-Policy", "sandbox; default-src 'none'")
                    .header("Referrer-Policy", "no-referrer")
                    .header(HttpHeaders.CACHE_CONTROL, "private, no-store")
                    .body(bytes);
        } catch (IllegalArgumentException | SecurityException e) {
            return ResponseEntity.notFound().build();
        } catch (RestClientException e) {
            return unavailable(e);
        }
    }

    @PatchMapping("/{tripId}/files/{fileId}")
    @Operation(summary = "Rename a file or change its category")
    public ResponseEntity<?> update(@PathVariable String tripId, @PathVariable String fileId,
                                    @RequestBody Map<String, Object> body, HttpServletRequest req) {
        String user = owner(req);
        if (user == null) return ResponseEntity.status(401).build();
        String owner = access.actingOwner(tripId, user, Section.FILES, true);
        if (owner == null) return ResponseEntity.notFound().build();

        Map<String, Object> patch = new HashMap<>();
        if (body.containsKey("category")) {
            Object c = body.get("category");
            patch.put("category", c != null ? c.toString() : null);
        }
        if (body.containsKey("filename")) {
            String current;
            try {
                TravelFile f = client.getFile(tripId, fileId, owner);
                if (f == null) return ResponseEntity.notFound().build();
                current = f.filename();
            } catch (IllegalArgumentException | SecurityException e) {
                return ResponseEntity.notFound().build();
            } catch (RestClientException e) {
                return unavailable(e);
            }
            String name = safeFilename(body.get("filename") != null ? body.get("filename").toString() : null);
            if (name == null) return bad("Invalid filename");
            // Keep the type fixed: a rename can't turn a .txt into a .pdf or vice versa.
            if (FileKind.fromExtension(name) != FileKind.fromExtension(current)) {
                return bad("Renaming cannot change the file extension");
            }
            patch.put("filename", name);
        }
        if (patch.isEmpty()) return bad("Nothing to update");

        try {
            return ResponseEntity.ok(FileView.of(client.updateFile(tripId, fileId, owner, patch)));
        } catch (IllegalArgumentException | SecurityException e) {
            return ResponseEntity.notFound().build();
        } catch (IllegalStateException e) {
            return bad("Invalid update");
        } catch (RestClientException e) {
            return unavailable(e);
        }
    }

    @DeleteMapping("/{tripId}/files/{fileId}")
    @Operation(summary = "Delete a file")
    public ResponseEntity<?> delete(@PathVariable String tripId, @PathVariable String fileId,
                                    HttpServletRequest req) {
        String user = owner(req);
        if (user == null) return ResponseEntity.status(401).build();
        String owner = access.actingOwner(tripId, user, Section.FILES, true);
        if (owner == null) return ResponseEntity.notFound().build();
        try {
            TravelFile removed = client.deleteFile(tripId, fileId, owner);
            if (removed != null) deleteObjectQuietly(removed.objectId(), owner);
            return ResponseEntity.noContent().build();
        } catch (IllegalArgumentException | SecurityException e) {
            return ResponseEntity.notFound().build();
        } catch (RestClientException e) {
            return unavailable(e);
        }
    }

    // ── helpers ──────────────────────────────────────────────────────────────

    static boolean contentMatches(FileKind kind, byte[] bytes) {
        if (kind == FileKind.PDF) {
            byte[] magic = "%PDF-".getBytes(StandardCharsets.US_ASCII);
            if (bytes.length < magic.length) return false;
            for (int i = 0; i < magic.length; i++) if (bytes[i] != magic[i]) return false;
            return true;
        }
        for (byte b : bytes) if (b == 0) return false;   // binary masquerading as text
        try {
            StandardCharsets.UTF_8.newDecoder()
                    .onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT)
                    .decode(ByteBuffer.wrap(bytes));
            return true;
        } catch (CharacterCodingException e) {
            return false;
        }
    }

    /** Basename only, no control/bidi chars, ≤ 255 chars; null if nothing usable remains. */
    static String safeFilename(String raw) {
        if (raw == null) return null;
        String name = raw.replace('\\', '/');
        name = name.substring(name.lastIndexOf('/') + 1);
        StringBuilder sb = new StringBuilder();
        name.codePoints()
                .filter(cp -> !Character.isISOControl(cp) && Character.getType(cp) != Character.FORMAT)
                .forEach(sb::appendCodePoint);
        name = sb.toString().trim();
        if (name.isEmpty() || name.equals(".") || name.equals("..")) return null;
        if (name.length() > 255) {
            int dot = name.lastIndexOf('.');
            String ext = dot > 0 && name.length() - dot <= 10 ? name.substring(dot) : "";
            name = name.substring(0, 255 - ext.length()) + ext;
        }
        return name;
    }

    private void deleteObjectQuietly(String objectId, String owner) {
        try {
            storage.deleteObject(objectId, owner);
        } catch (RuntimeException e) {
            log.warn("[TravelFileController] could not delete stored object {}: {}", objectId, e.getMessage());
        }
    }

    private static String owner(HttpServletRequest req) {
        return (String) req.getAttribute("authenticatedUserUuid");
    }

    private static ResponseEntity<Map<String, String>> bad(String msg) {
        return ResponseEntity.badRequest().body(Map.of("error", msg));
    }

    private static ResponseEntity<?> unavailable(RestClientException e) {
        log.warn("[TravelFileController] downstream unavailable: {}", e.getMessage());
        return ResponseEntity.status(503).body(Map.of("error", "File storage unavailable"));
    }
}
