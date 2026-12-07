package com.agentsystem.travel.controller;

import com.agentsystem.travel.TravelAccessService;
import com.agentsystem.travel.TravelInnerClient;
import com.agentsystem.user.entity.User;
import com.agentsystem.user.entity.UserStatus;
import com.agentsystem.user.service.UserAccountService;
import jakarta.servlet.http.HttpServletRequest;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.http.ResponseEntity;

import java.util.Map;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
class TravelShareControllerTest {

    @Mock TravelInnerClient client;
    @Mock TravelAccessService access;
    @Mock UserAccountService users;
    @Mock HttpServletRequest request;
    @InjectMocks TravelShareController controller;

    private void as(String uuid) {
        when(request.getAttribute("authenticatedUserUuid")).thenReturn(uuid);
    }

    @Test
    void share_unknownEmail_404() {
        as("owner");
        when(users.findActiveUser("bob@example.com")).thenReturn(Optional.empty());

        ResponseEntity<?> r = controller.share("t1", Map.of("email", "Bob@Example.com"), request);

        assertThat(r.getStatusCode().value()).isEqualTo(404);
        verifyNoInteractions(client);
    }

    @Test
    void share_withSelf_400() {
        as("owner");
        when(users.findActiveUser("me@example.com"))
                .thenReturn(Optional.of(new User("owner", "me@example.com", UserStatus.USER, true)));

        ResponseEntity<?> r = controller.share("t1", Map.of("email", "me@example.com"), request);

        assertThat(r.getStatusCode().value()).isEqualTo(400);
        verifyNoInteractions(client);
    }

    @Test
    void share_invalidPermission_400() {
        as("owner");
        ResponseEntity<?> r = controller.share("t1", Map.of("email", "b@x.com", "permission", "ADMIN"), request);
        assertThat(r.getStatusCode().value()).isEqualTo(400);
    }

    @SuppressWarnings("unchecked")
    @Test
    void share_success_resolvesGrantee_andEvictsAccessCache() {
        as("owner");
        when(request.getAttribute("authenticatedEmail")).thenReturn("owner@example.com");
        when(users.findActiveUser("bob@example.com"))
                .thenReturn(Optional.of(new User("bob-uuid", "bob@example.com", UserStatus.USER, true)));

        ResponseEntity<?> r = controller.share("t1",
                Map.of("email", "bob@example.com", "permission", "write", "files", true), request);

        assertThat(r.getStatusCode().value()).isEqualTo(200);
        ArgumentCaptor<Map<String, Object>> body = ArgumentCaptor.forClass(Map.class);
        verify(client).upsertShare(eq("t1"), eq("owner"), body.capture());
        assertThat(body.getValue()).containsEntry("granteeUuid", "bob-uuid")
                .containsEntry("permission", "WRITE")
                .containsEntry("files", true)
                .containsEntry("expense", false)
                .containsEntry("memories", false);
        verify(access).evict("t1");
    }

    @Test
    void share_notOwner_404() {
        as("intruder");
        when(request.getAttribute("authenticatedEmail")).thenReturn("i@example.com");
        when(users.findActiveUser("bob@example.com"))
                .thenReturn(Optional.of(new User("bob-uuid", "bob@example.com", UserStatus.USER, true)));
        when(client.upsertShare(eq("t1"), eq("intruder"), any())).thenThrow(new IllegalArgumentException("Not found"));

        ResponseEntity<?> r = controller.share("t1", Map.of("email", "bob@example.com"), request);

        assertThat(r.getStatusCode().value()).isEqualTo(404);
        verify(access, never()).evict(any());
    }

    @Test
    void unshare_evicts() {
        as("owner");
        ResponseEntity<?> r = controller.unshare("t1", "s1", request);
        assertThat(r.getStatusCode().value()).isEqualTo(204);
        verify(client).deleteShare("t1", "s1", "owner");
        verify(access).evict("t1");
    }

    @Test
    void unauthenticated_401() {
        as(null);
        assertThat(controller.sharedWithMe(request).getStatusCode().value()).isEqualTo(401);
    }
}
