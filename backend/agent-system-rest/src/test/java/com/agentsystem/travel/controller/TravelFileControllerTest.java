package com.agentsystem.travel.controller;

import com.agentsystem.storage.StorageClient;
import com.agentsystem.travel.TravelInnerClient;
import com.agentsystem.travel.TravelInnerClient.TravelFile;
import jakarta.servlet.http.HttpServletRequest;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.http.ResponseEntity;
import org.springframework.mock.web.MockMultipartFile;

import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
class TravelFileControllerTest {

    @Mock TravelInnerClient client;
    @Mock StorageClient storage;
    @Mock HttpServletRequest request;
    @Mock com.agentsystem.travel.TravelAccessService access;
    @InjectMocks TravelFileController controller;

    private void as(String uuid) {
        when(request.getAttribute("authenticatedUserUuid")).thenReturn(uuid);
        // The caller owns every trip unless a test says otherwise.
        if (uuid != null) {
            lenient().when(access.actingOwner(anyString(), eq(uuid), any(), anyBoolean())).thenReturn(uuid);
        }
    }

    private TravelFile file(String contentType) {
        return new TravelFile("f1", "t1", "obj-1", "ticket.html", "Flights", contentType, 5, Instant.now());
    }

    private MockMultipartFile upload(String name, byte[] bytes) {
        return new MockMultipartFile("file", name, "application/octet-stream", bytes);
    }

    // ── upload validation ─────────────────────────────────────────────────────

    @Test
    void upload_unauthenticated_401() {
        as(null);
        ResponseEntity<?> r = controller.upload("t1", upload("a.txt", "hi".getBytes()), null, request);
        assertThat(r.getStatusCode().value()).isEqualTo(401);
        verifyNoInteractions(client, storage);
    }

    @Test
    void upload_over8Mb_413() {
        as("alice");
        byte[] big = new byte[(int) TravelFileController.MAX_FILE_SIZE + 1];
        ResponseEntity<?> r = controller.upload("t1", upload("a.txt", big), null, request);
        assertThat(r.getStatusCode().value()).isEqualTo(413);
        verifyNoInteractions(storage);
    }

    @Test
    void upload_disallowedExtension_400() {
        as("alice");
        ResponseEntity<?> r = controller.upload("t1", upload("evil.svg", "<svg/>".getBytes()), null, request);
        assertThat(r.getStatusCode().value()).isEqualTo(400);
        verifyNoInteractions(storage);
    }

    @Test
    void upload_pdfWithoutMagic_400() {
        as("alice");
        ResponseEntity<?> r = controller.upload("t1", upload("fake.pdf", "<html>".getBytes()), null, request);
        assertThat(r.getStatusCode().value()).isEqualTo(400);
        verifyNoInteractions(storage);
    }

    @Test
    void upload_binaryAsTxt_400() {
        as("alice");
        ResponseEntity<?> r = controller.upload("t1", upload("x.txt", new byte[]{'M', 'Z', 0, 1}), null, request);
        assertThat(r.getStatusCode().value()).isEqualTo(400);
    }

    @Test
    void upload_otherUsersTrip_404_nothingStored() {
        as("mallory");
        when(client.listFiles("t1", "mallory")).thenThrow(new IllegalArgumentException("Not found"));
        ResponseEntity<?> r = controller.upload("t1", upload("a.md", "# hi".getBytes()), "Hotel", request);
        assertThat(r.getStatusCode().value()).isEqualTo(404);
        verifyNoInteractions(storage);
    }

    @Test
    void upload_ignoresClientContentType_andStoresCanonicalType() {
        as("alice");
        when(client.listFiles("t1", "alice")).thenReturn(List.of());
        when(storage.uploadObject(any(), eq("t.html"), eq("text/html"), eq("alice"), eq("TRAVEL_FILE"), eq("t1")))
                .thenReturn(new StorageClient.UploadResult("obj-1", "k"));
        when(client.createFile(eq("t1"), eq("alice"), anyMap())).thenReturn(file("text/html"));

        MockMultipartFile f = new MockMultipartFile("file", "../t.html", "application/pdf",
                "<p>hi</p>".getBytes(StandardCharsets.UTF_8));
        ResponseEntity<?> r = controller.upload("t1", f, "Flights", request);

        assertThat(r.getStatusCode().value()).isEqualTo(201);
        TravelFileController.FileView view = (TravelFileController.FileView) r.getBody();
        assertThat(view.fileType()).isEqualTo("html");
    }

    @Test
    void upload_metadataFails_rollsBackStoredObject() {
        as("alice");
        when(client.listFiles("t1", "alice")).thenReturn(List.of());
        when(storage.uploadObject(any(), any(), any(), any(), any(), any()))
                .thenReturn(new StorageClient.UploadResult("obj-9", "k"));
        when(client.createFile(any(), any(), anyMap())).thenThrow(new IllegalStateException("Conflict"));

        ResponseEntity<?> r = controller.upload("t1", upload("a.txt", "hi".getBytes()), null, request);

        assertThat(r.getStatusCode().value()).isEqualTo(409);
        verify(storage).deleteObject("obj-9", "alice");
    }

    // ── content serving ───────────────────────────────────────────────────────

    @Test
    void content_html_isServedAsPlainTextWithSandboxHeaders() {
        as("alice");
        when(client.getFile("t1", "f1", "alice")).thenReturn(file("text/html"));
        when(storage.getObject("obj-1")).thenReturn(new StorageClient.ObjectMetadata(
                "obj-1", "k", "alice", "TRAVEL_FILE", "t1", "text/html", 5, "u"));
        when(storage.downloadObject("obj-1")).thenReturn("<script>".getBytes());

        ResponseEntity<?> r = controller.content("t1", "f1", request);

        assertThat(r.getStatusCode().value()).isEqualTo(200);
        assertThat(r.getHeaders().getContentType().toString()).startsWith("text/plain");
        assertThat(r.getHeaders().getFirst("X-Content-Type-Options")).isEqualTo("nosniff");
        assertThat(r.getHeaders().getFirst("Content-Security-Policy")).contains("sandbox");
        assertThat(r.getHeaders().getFirst("Content-Disposition")).startsWith("attachment");
    }

    @Test
    void content_storedObjectOwnedBySomeoneElse_404() {
        as("alice");
        when(client.getFile("t1", "f1", "alice")).thenReturn(file("application/pdf"));
        when(storage.getObject("obj-1")).thenReturn(new StorageClient.ObjectMetadata(
                "obj-1", "k", "bob", "TRAVEL_FILE", "t1", "application/pdf", 5, "u"));

        ResponseEntity<?> r = controller.content("t1", "f1", request);

        assertThat(r.getStatusCode().value()).isEqualTo(404);
        verify(storage, never()).downloadObject(any());
    }

    @Test
    void content_notOwnedFile_404() {
        as("mallory");
        when(client.getFile("t1", "f1", "mallory")).thenThrow(new IllegalArgumentException("Not found"));
        assertThat(controller.content("t1", "f1", request).getStatusCode().value()).isEqualTo(404);
        verifyNoInteractions(storage);
    }

    // ── list / update ─────────────────────────────────────────────────────────

    @Test
    void list_neverExposesObjectId() {
        as("alice");
        when(client.listFiles("t1", "alice")).thenReturn(List.of(file("text/plain")));
        ResponseEntity<?> r = controller.list("t1", request);
        assertThat(r.getBody().toString()).doesNotContain("obj-1");
    }

    @Test
    void update_renameCannotChangeExtension() {
        as("alice");
        when(client.getFile("t1", "f1", "alice")).thenReturn(file("text/html"));
        ResponseEntity<?> r = controller.update("t1", "f1", Map.of("filename", "ticket.pdf"), request);
        assertThat(r.getStatusCode().value()).isEqualTo(400);
        verify(client, never()).updateFile(any(), any(), any(), any());
    }

    @Test
    void safeFilename_stripsPathsAndBidi() {
        assertThat(TravelFileController.safeFilename("C:\\Users\\x\\a\u202Etxt.md")).isEqualTo("atxt.md");
        assertThat(TravelFileController.safeFilename("/..")).isNull();
    }

    // ── shared access ─────────────────────────────────────────────────────────

    @Test
    void list_userWithoutFilesAccess_404_andNeverCallsDownstream() {
        when(request.getAttribute("authenticatedUserUuid")).thenReturn("friend");
        when(access.actingOwner("t1", "friend", com.agentsystem.travel.TravelAccessService.Section.FILES, false))
                .thenReturn(null);

        ResponseEntity<?> r = controller.list("t1", request);

        assertThat(r.getStatusCode().value()).isEqualTo(404);
        verifyNoInteractions(client, storage);
    }

    @Test
    void delete_readOnlyGrantee_404() {
        when(request.getAttribute("authenticatedUserUuid")).thenReturn("friend");
        when(access.actingOwner("t1", "friend", com.agentsystem.travel.TravelAccessService.Section.FILES, true))
                .thenReturn(null);

        ResponseEntity<?> r = controller.delete("t1", "f1", request);

        assertThat(r.getStatusCode().value()).isEqualTo(404);
        verifyNoInteractions(client, storage);
    }

    @Test
    void content_grantee_readsOwnersObject() {
        when(request.getAttribute("authenticatedUserUuid")).thenReturn("friend");
        when(access.actingOwner("t1", "friend", com.agentsystem.travel.TravelAccessService.Section.FILES, false))
                .thenReturn("alice");
        when(client.getFile("t1", "f1", "alice")).thenReturn(file("text/plain"));
        when(storage.getObject("obj-1")).thenReturn(
                new StorageClient.ObjectMetadata("obj-1", "key", "alice", TravelFileController.ENTITY_TYPE, "t1", "text/plain", 2, null));
        when(storage.downloadObject("obj-1")).thenReturn("hi".getBytes());

        ResponseEntity<?> r = controller.content("t1", "f1", request);

        assertThat(r.getStatusCode().value()).isEqualTo(200);
    }
}
