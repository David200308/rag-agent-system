package com.agentsystem.travel.controller;

import com.agentsystem.storage.StorageClient;
import com.agentsystem.travel.TravelInnerClient;
import com.agentsystem.travel.TravelInnerClient.TravelMemory;
import jakarta.servlet.http.HttpServletRequest;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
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
class TravelMemoryControllerTest {

    @Mock TravelInnerClient client;
    @Mock StorageClient storage;
    @Mock HttpServletRequest request;
    @Mock com.agentsystem.travel.TravelAccessService access;
    @InjectMocks TravelMemoryController controller;

    private static final byte[] JPEG = {(byte) 0xFF, (byte) 0xD8, (byte) 0xFF, (byte) 0xE0, 0, 0};

    private void as(String uuid) {
        when(request.getAttribute("authenticatedUserUuid")).thenReturn(uuid);
        // The caller owns every trip unless a test says otherwise.
        if (uuid != null) {
            lenient().when(access.actingOwner(anyString(), eq(uuid), any(), anyBoolean())).thenReturn(uuid);
        }
    }

    private TravelMemory memory(String video) {
        return new TravelMemory("m1", "t1", "orig-1", "IMG_1.HEIC", "image/heic", 100,
                "thumb-1", "prev-1", video, video == null ? null : 50L, 4032, 3024,
                null, null, null, null, Instant.now());
    }

    private StorageClient.ObjectMetadata obj(String id, String owner) {
        return new StorageClient.ObjectMetadata(id, "k", owner, "TRAVEL_MEMORY", "t1", "x", 1, "u");
    }

    private MockMultipartFile part(String field, String name, byte[] b) {
        return new MockMultipartFile(field, name, "application/octet-stream", b);
    }

    @Test
    void create_unauthenticated_401() {
        as(null);
        ResponseEntity<?> r = controller.create("t1", part("original", "a.jpg", JPEG), null,
                null, null, null, null, null, null, request);
        assertThat(r.getStatusCode().value()).isEqualTo(401);
        verifyNoInteractions(client, storage);
    }

    @Test
    void create_over8Mb_413() {
        as("alice");
        byte[] big = new byte[(int) TravelMemoryController.MAX_ORIGINAL + 1];
        ResponseEntity<?> r = controller.create("t1", part("original", "a.jpg", big), null,
                null, null, null, null, null, null, request);
        assertThat(r.getStatusCode().value()).isEqualTo(413);
        verifyNoInteractions(storage);
    }

    @Test
    void create_spoofedJpeg_400() {
        as("alice");
        ResponseEntity<?> r = controller.create("t1", part("original", "a.jpg", "<svg onload=x>".getBytes()),
                null, null, null, null, null, null, null, request);
        assertThat(r.getStatusCode().value()).isEqualTo(400);
        verifyNoInteractions(storage);
    }

    @Test
    void create_nonJpegThumb_400() {
        as("alice");
        ResponseEntity<?> r = controller.create("t1", part("original", "a.jpg", JPEG),
                part("thumb", "t.png", "<html>".getBytes()), null, null, null, null, null, null, request);
        assertThat(r.getStatusCode().value()).isEqualTo(400);
        verifyNoInteractions(storage);
    }

    @Test
    void create_otherUsersTrip_404_nothingStored() {
        as("mallory");
        when(client.listMemories("t1", "mallory")).thenThrow(new IllegalArgumentException("Not found"));
        ResponseEntity<?> r = controller.create("t1", part("original", "a.jpg", JPEG), null,
                null, null, null, null, null, null, request);
        assertThat(r.getStatusCode().value()).isEqualTo(404);
        verifyNoInteractions(storage);
    }

    @Test
    void create_badDate_rollsBackBothStoredObjects() {
        as("alice");
        when(client.listMemories("t1", "alice")).thenReturn(List.of());
        when(storage.uploadObject(any(), any(), any(), any(), any(), any()))
                .thenReturn(new StorageClient.UploadResult("orig-9", "k"), new StorageClient.UploadResult("thumb-9", "k"));
        when(client.createMemory(any(), any(), anyMap())).thenThrow(new IllegalStateException("Conflict"));

        ResponseEntity<?> r = controller.create("t1", part("original", "a.jpg", JPEG), part("thumb", "t.jpg", JPEG),
                null, null, null, null, "2026-99-99", null, request);

        assertThat(r.getStatusCode().value()).isEqualTo(400);
        verify(storage).deleteObject("orig-9", "alice");
        verify(storage).deleteObject("thumb-9", "alice");
    }

    @Test
    void create_storesCanonicalTypeUnderMemoryEntity() {
        as("alice");
        when(client.listMemories("t1", "alice")).thenReturn(List.of());
        when(storage.uploadObject(any(), eq("a.jpg"), eq("image/jpeg"), eq("alice"), eq("TRAVEL_MEMORY"), eq("t1")))
                .thenReturn(new StorageClient.UploadResult("orig-1", "k"));
        when(client.createMemory(eq("t1"), eq("alice"), anyMap())).thenReturn(memory(null));

        ResponseEntity<?> r = controller.create("t1", part("original", "a.jpg", JPEG), null,
                null, null, null, null, null, null, request);

        assertThat(r.getStatusCode().value()).isEqualTo(201);
        assertThat(r.getBody().toString()).doesNotContain("orig-1").doesNotContain("thumb-1");
    }

    @Test
    void putVideo_requiresQuickTime() {
        as("alice");
        ResponseEntity<?> r = controller.putVideo("t1", "m1", part("file", "x.mov", JPEG), request);
        assertThat(r.getStatusCode().value()).isEqualTo(400);
        verifyNoInteractions(storage);
    }

    @Test
    void putPreview_replacesAndDeletesOldObject() {
        as("alice");
        when(client.getMemory("t1", "m1", "alice")).thenReturn(memory(null));
        when(storage.uploadObject(any(), any(), eq("image/jpeg"), eq("alice"), eq("TRAVEL_MEMORY"), eq("t1")))
                .thenReturn(new StorageClient.UploadResult("prev-2", "k"));
        when(client.updateMemory(eq("t1"), eq("m1"), eq("alice"), anyMap())).thenReturn(memory(null));

        ResponseEntity<?> r = controller.putPreview("t1", "m1", part("file", "p.jpg", JPEG), 2048, 1536, request);

        assertThat(r.getStatusCode().value()).isEqualTo(200);
        verify(storage).deleteObject("prev-1", "alice");
    }

    @Test
    void update_onlyPassesUserFields() {
        as("alice");
        when(client.updateMemory(eq("t1"), eq("m1"), eq("alice"), anyMap())).thenReturn(memory(null));
        controller.update("t1", "m1", Map.of("caption", "hi", "previewObjectId", "someone-elses-object"), request);

        @SuppressWarnings("unchecked")
        ArgumentCaptor<Map<String, Object>> cap = ArgumentCaptor.forClass(Map.class);
        verify(client).updateMemory(eq("t1"), eq("m1"), eq("alice"), cap.capture());
        assertThat(cap.getValue()).containsOnlyKeys("caption");
    }

    @Test
    void asset_original_isDownloadOnly() {
        as("alice");
        when(client.getMemory("t1", "m1", "alice")).thenReturn(memory(null));
        when(storage.getObject("orig-1")).thenReturn(obj("orig-1", "alice"));
        when(storage.downloadObject("orig-1")).thenReturn(new byte[]{1});

        ResponseEntity<?> r = controller.asset("t1", "m1", "original", request);

        assertThat(r.getHeaders().getContentType().toString()).isEqualTo("application/octet-stream");
        assertThat(r.getHeaders().getFirst("Content-Disposition")).startsWith("attachment");
        assertThat(r.getHeaders().getFirst("X-Content-Type-Options")).isEqualTo("nosniff");
    }

    @Test
    void asset_objectOwnedBySomeoneElse_404() {
        as("alice");
        when(client.getMemory("t1", "m1", "alice")).thenReturn(memory(null));
        when(storage.getObject("thumb-1")).thenReturn(obj("thumb-1", "bob"));

        assertThat(controller.asset("t1", "m1", "thumb", request).getStatusCode().value()).isEqualTo(404);
        verify(storage, never()).downloadObject(any());
    }

    @Test
    void asset_missingVideo_404() {
        as("alice");
        when(client.getMemory("t1", "m1", "alice")).thenReturn(memory(null));
        assertThat(controller.asset("t1", "m1", "video", request).getStatusCode().value()).isEqualTo(404);
        verifyNoInteractions(storage);
    }

    @Test
    void delete_removesEveryStoredObject() {
        as("alice");
        when(client.deleteMemory("t1", "m1", "alice")).thenReturn(memory("vid-1"));

        controller.delete("t1", "m1", request);

        verify(storage).deleteObject("orig-1", "alice");
        verify(storage).deleteObject("thumb-1", "alice");
        verify(storage).deleteObject("prev-1", "alice");
        verify(storage).deleteObject("vid-1", "alice");
    }
}
