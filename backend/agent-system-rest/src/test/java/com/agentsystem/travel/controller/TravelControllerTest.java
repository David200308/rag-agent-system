package com.agentsystem.travel.controller;

import com.agentsystem.travel.TravelInnerClient;

import jakarta.servlet.http.HttpServletRequest;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.http.ResponseEntity;

import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
class TravelControllerTest {

    @Mock TravelInnerClient client;
    @Mock com.agentsystem.storage.StorageClient storage;
    @Mock HttpServletRequest request;
    @Mock com.agentsystem.travel.TravelAccessService access;
    @InjectMocks TravelController controller;

    private void stubUuid(String uuid) {
        when(request.getAttribute("authenticatedUserUuid")).thenReturn(uuid);
        // The caller owns every trip unless a test says otherwise.
        lenient().when(access.actingOwner(anyString(), eq(uuid), any(), anyBoolean())).thenReturn(uuid);
        lenient().when(access.access(anyString(), eq(uuid)))
                .thenReturn(new TravelInnerClient.TripAccess("id-1", uuid, "OWNER", true, true, true));
    }

    private void stubGrantee(String uuid, String role, boolean expense) {
        when(request.getAttribute("authenticatedUserUuid")).thenReturn(uuid);
        var a = new TravelInnerClient.TripAccess("id-1", "owner-uuid", role, expense, false, false);
        lenient().when(access.access("id-1", uuid)).thenReturn(a);
        lenient().when(access.actingOwner(eq("id-1"), eq(uuid), any(), anyBoolean())).thenAnswer(inv ->
                com.agentsystem.travel.TravelAccessService.allows(a, inv.getArgument(2), inv.getArgument(3))
                        ? "owner-uuid" : null);
    }

    // ── list ──────────────────────────────────────────────────────────────────

    @Test
    void list_returnsOkWithRecords() {
        stubUuid("user@test.com");
        Map<String, Object> record = Map.of("id", "id-1", "title", "Trip");
        when(client.list("user@test.com")).thenReturn(List.of(record));

        ResponseEntity<List<Object>> resp = controller.list(request);

        assertThat(resp.getStatusCode().value()).isEqualTo(200);
        assertThat(resp.getBody()).hasSize(1);
        assertThat(resp.getBody().get(0)).isEqualTo(record);
    }

    @Test
    void list_noUuid_usesAnonymous() {
        when(request.getAttribute("authenticatedUserUuid")).thenReturn(null);
        when(client.list("anonymous")).thenReturn(List.of());

        ResponseEntity<List<Object>> resp = controller.list(request);

        assertThat(resp.getStatusCode().value()).isEqualTo(200);
        assertThat(resp.getBody()).isEmpty();
        verify(client).list("anonymous");
    }

    // ── expenses ──────────────────────────────────────────────────────────────

    @Test
    void expenses_ownerMatch_returnsList() {
        stubUuid("user@test.com");
        List<Object> expenses = List.of(Map.of("category", "Flight"));
        when(client.getExpenses("id-1", "user@test.com")).thenReturn(expenses);

        ResponseEntity<List<Object>> resp = controller.expenses("id-1", request);

        assertThat(resp.getStatusCode().value()).isEqualTo(200);
        assertThat(resp.getBody()).isEqualTo(expenses);
    }

    @Test
    void expenses_wrongOwner_returns403() {
        stubUuid("other@test.com");
        when(client.getExpenses("id-1", "other@test.com")).thenThrow(new SecurityException("Forbidden"));

        ResponseEntity<List<Object>> resp = controller.expenses("id-1", request);

        assertThat(resp.getStatusCode().value()).isEqualTo(403);
    }

    @Test
    void expenses_notFound_returns404() {
        stubUuid("user@test.com");
        when(client.getExpenses("missing", "user@test.com")).thenThrow(new IllegalArgumentException("Not found"));

        ResponseEntity<List<Object>> resp = controller.expenses("missing", request);

        assertThat(resp.getStatusCode().value()).isEqualTo(404);
    }

    // ── create ────────────────────────────────────────────────────────────────

    @Test
    void create_returns201WithRecord() {
        stubUuid("user@test.com");
        Map<String, Object> saved = Map.of("id", "new-id", "title", "Japan Trip");
        Map<String, Object> body = Map.of("title", "Japan Trip");
        when(client.create("user@test.com", body)).thenReturn(saved);

        ResponseEntity<Object> resp = controller.create(body, request);

        assertThat(resp.getStatusCode().value()).isEqualTo(201);
        assertThat(resp.getBody()).isEqualTo(saved);
    }

    // ── update ────────────────────────────────────────────────────────────────

    @Test
    void update_ownerMatch_returns200() {
        stubUuid("user@test.com");
        Map<String, Object> updated = Map.of("id", "id-1", "title", "Updated");
        Map<String, Object> body = Map.of("title", "Updated");
        when(client.update("id-1", "user@test.com", body)).thenReturn(updated);

        ResponseEntity<Object> resp = controller.update("id-1", body, request);

        assertThat(resp.getStatusCode().value()).isEqualTo(200);
        assertThat(resp.getBody()).isEqualTo(updated);
    }

    @Test
    void update_noAccess_returns404() {
        stubUuid("other@test.com");
        when(access.access("id-1", "other@test.com")).thenReturn(null);

        ResponseEntity<Object> resp = controller.update("id-1", Map.of("title", "X"), request);

        assertThat(resp.getStatusCode().value()).isEqualTo(404);
        verify(client, never()).update(any(), any(), any());
    }

    // ── shared access ─────────────────────────────────────────────────────────

    @Test
    void update_readOnlyGrantee_returns403() {
        stubGrantee("friend", "READ", true);

        ResponseEntity<Object> resp = controller.update("id-1", Map.of("title", "X"), request);

        assertThat(resp.getStatusCode().value()).isEqualTo(403);
        verify(client, never()).update(any(), any(), any());
    }

    @Test
    void update_writeGrantee_actsAsOwner_andCannotTouchAllowChatOrUnsharedExpenses() {
        stubGrantee("friend", "WRITE", false);
        Map<String, Object> body = Map.of("title", "New", "allowChat", true, "expenses", List.of());

        controller.update("id-1", body, request);

        verify(client).update("id-1", "owner-uuid", Map.of("title", "New"));
    }

    @Test
    void update_writeGrantee_withExpenseShared_canSaveExpenses() {
        stubGrantee("friend", "WRITE", true);
        Map<String, Object> body = Map.of("expenses", List.of());

        controller.update("id-1", body, request);

        verify(client).update("id-1", "owner-uuid", Map.of("expenses", List.of()));
    }

    @Test
    void update_writeGrantee_onlyForbiddenFields_returns403() {
        stubGrantee("friend", "WRITE", true);

        ResponseEntity<Object> resp = controller.update("id-1", Map.of("allowChat", true), request);

        assertThat(resp.getStatusCode().value()).isEqualTo(403);
    }

    @Test
    void expenses_granteeWithoutExpenseSection_returns404() {
        stubGrantee("friend", "WRITE", false);

        ResponseEntity<List<Object>> resp = controller.expenses("id-1", request);

        assertThat(resp.getStatusCode().value()).isEqualTo(404);
        verify(client, never()).getExpenses(any(), any());
    }

    @Test
    void expenses_granteeWithExpenseSection_readsAsOwner() {
        stubGrantee("friend", "READ", true);
        when(client.getExpenses("id-1", "owner-uuid")).thenReturn(List.of());

        ResponseEntity<List<Object>> resp = controller.expenses("id-1", request);

        assertThat(resp.getStatusCode().value()).isEqualTo(200);
    }

    // ── delete ────────────────────────────────────────────────────────────────

    @Test
    void delete_ownerMatch_returns204() {
        stubUuid("user@test.com");

        ResponseEntity<Void> resp = controller.delete("id-1", request);

        assertThat(resp.getStatusCode().value()).isEqualTo(204);
        verify(client).delete("id-1", "user@test.com");
    }

    @Test
    void delete_wrongOwner_returns403() {
        stubUuid("other@test.com");
        doThrow(new SecurityException("Forbidden")).when(client).delete("id-1", "other@test.com");

        ResponseEntity<Void> resp = controller.delete("id-1", request);

        assertThat(resp.getStatusCode().value()).isEqualTo(403);
    }

    @Test
    void delete_alsoRemovesStoredFileBytes() {
        stubUuid("user@test.com");
        var f = new TravelInnerClient.TravelFile("f1", "id-1", "obj-1", "t.pdf", null,
                "application/pdf", 10, java.time.Instant.now());
        when(client.listFiles("id-1", "user@test.com")).thenReturn(List.of(f));

        ResponseEntity<Void> resp = controller.delete("id-1", request);

        assertThat(resp.getStatusCode().value()).isEqualTo(204);
        verify(storage).deleteObject("obj-1", "user@test.com");
    }

    @Test
    void delete_wrongOwner_doesNotTouchStorage() {
        stubUuid("other@test.com");
        when(client.listFiles("id-1", "other@test.com")).thenThrow(new IllegalArgumentException("Not found"));
        doThrow(new SecurityException("Forbidden")).when(client).delete("id-1", "other@test.com");

        controller.delete("id-1", request);

        verifyNoInteractions(storage);
    }

    @Test
    void delete_alsoRemovesMemoryObjects() {
        stubUuid("user@test.com");
        var m = new TravelInnerClient.TravelMemory("m1", "id-1", "o1", "a.jpg", "image/jpeg", 1,
                "t1", "p1", "v1", 1L, null, null, null, null, null, null, java.time.Instant.now());
        when(client.listMemories("id-1", "user@test.com")).thenReturn(List.of(m));

        controller.delete("id-1", request);

        verify(storage).deleteObject("o1", "user@test.com");
        verify(storage).deleteObject("t1", "user@test.com");
        verify(storage).deleteObject("p1", "user@test.com");
        verify(storage).deleteObject("v1", "user@test.com");
    }

    // ── flight refresh ────────────────────────────────────────────────────────

    @Test
    void refreshFlight_needsEditAccessAndRelaysRefusal() {
        stubGrantee("u", "READ", false);
        assertThat(controller.refreshFlight("id-1", "f", request).getStatusCode().value()).isEqualTo(404);
        verify(client, never()).refreshFlight(any(), any(), any());

        stubGrantee("w", "WRITE", false);
        assertThat(controller.refreshFlight("id-1", "f", request).getStatusCode().value()).isEqualTo(202);
        verify(client).refreshFlight("id-1", "f", "owner-uuid");

        doThrow(new IllegalStateException()).when(client).refreshFlight(any(), any(), any());
        assertThat(controller.refreshFlight("id-1", "f", request).getStatusCode().value()).isEqualTo(409);
    }
}
