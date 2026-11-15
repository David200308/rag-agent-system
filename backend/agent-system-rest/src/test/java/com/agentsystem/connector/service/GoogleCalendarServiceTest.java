package com.agentsystem.connector.service;

import com.agentsystem.connector.service.impl.GoogleCalendarServiceImpl;

import com.agentsystem.connector.entity.ConnectorToken;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.web.client.RestClient;

import java.time.LocalDateTime;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class GoogleCalendarServiceTest {

    @Mock ConnectorTokenStore      tokenStore;
    @Mock RestClient.Builder       restClientBuilder;

    GoogleCalendarServiceImpl service;

    @BeforeEach
    void setUp() {
        service = new GoogleCalendarServiceImpl(tokenStore, restClientBuilder);
        // Real reconnect-hint logic on top of the stubbed findValid()
        lenient().when(tokenStore.requireGoogleAccessToken(any(), any())).thenCallRealMethod();
    }

    // ── isConnected ───────────────────────────────────────────────────────────

    @Test
    void isConnected_tokenPresent_returnsTrue() {
        when(tokenStore.findValid("google", "user@test.com", null))
                .thenReturn(Optional.of(ConnectorToken.builder().build()));

        assertThat(service.isConnected("user@test.com", null)).isTrue();
    }

    @Test
    void isConnected_noToken_returnsFalse() {
        when(tokenStore.findValid("google", "user@test.com", null))
                .thenReturn(Optional.empty());

        assertThat(service.isConnected("user@test.com", null)).isFalse();
    }

    @Test
    void isConnected_nullEmail_checksEmptyStringInRepo() {
        when(tokenStore.findValid("google", "", null))
                .thenReturn(Optional.empty());

        assertThat(service.isConnected(null, null)).isFalse();
    }

    @Test
    void isConnected_withOrgId_usesOrgScopedRepo() {
        when(tokenStore.findValid("google", "user@test.com", "org-1"))
                .thenReturn(Optional.of(ConnectorToken.builder().build()));

        assertThat(service.isConnected("user@test.com", "org-1")).isTrue();
    }

    @Test
    void isConnected_withOrgId_noToken_returnsFalse() {
        when(tokenStore.findValid("google", "user@test.com", "org-1"))
                .thenReturn(Optional.empty());

        assertThat(service.isConnected("user@test.com", "org-1")).isFalse();
    }

    // ── listEvents — guard: not connected ────────────────────────────────────

    @Test
    void listEvents_noToken_throwsIllegalState() {
        when(tokenStore.findValid("google", "user@test.com", null))
                .thenReturn(Optional.empty());

        assertThatThrownBy(() -> service.listEvents("user@test.com", null, 10))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("not connected");
    }

    // ── createEvent — guard: not connected ───────────────────────────────────

    @Test
    void createEvent_noToken_throwsIllegalState() {
        when(tokenStore.findValid("google", "user@test.com", null))
                .thenReturn(Optional.empty());

        assertThatThrownBy(() ->
                service.createEvent("user@test.com", null, "Meeting",
                        "2025-06-10T14:00:00Z", "2025-06-10T15:00:00Z", null, null))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("not connected");
    }

    // ── non-expiring token passes the guard ───────────────────────────────────

    @Test
    void listEvents_nonExpiringToken_attemptsHttpCall() {
        ConnectorToken token = ConnectorToken.builder()
                .ownerUuid("user@test.com")
                .provider("google")
                .accessToken("valid-token")
                .expiresAt(LocalDateTime.now().plusHours(1))
                .build();
        when(tokenStore.findValid("google", "user@test.com", null))
                .thenReturn(Optional.of(token));

        // RestClient not set up — service will throw when attempting the HTTP call,
        // which confirms the token guard was passed successfully.
        assertThatThrownBy(() -> service.listEvents("user@test.com", null, 10))
                .isNotInstanceOf(IllegalStateException.class);
    }

    @Test
    void createEvent_nonExpiringToken_attemptsHttpCall() {
        ConnectorToken token = ConnectorToken.builder()
                .ownerUuid("user@test.com")
                .provider("google")
                .accessToken("valid-token")
                .expiresAt(LocalDateTime.now().plusHours(1))
                .build();
        when(tokenStore.findValid("google", "user@test.com", null))
                .thenReturn(Optional.of(token));

        assertThatThrownBy(() ->
                service.createEvent("user@test.com", null, "Meeting",
                        "2025-06-10T14:00:00Z", "2025-06-10T15:00:00Z", "Discuss", "Office"))
                .isNotInstanceOf(IllegalStateException.class);
    }

    // ── Helpers ───────────────────────────────────────────────────────────────

}
