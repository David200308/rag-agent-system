package com.agentsystem.connector.service;

import com.agentsystem.connector.service.impl.GoogleDocsServiceImpl;

import com.agentsystem.connector.entity.ConnectorToken;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.web.client.RestClient;

import java.lang.reflect.Method;
import java.time.LocalDateTime;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class GoogleDocsServiceTest {

    @Mock ConnectorTokenStore      tokenStore;
    @Mock RestClient.Builder       restClientBuilder;

    GoogleDocsServiceImpl service;

    @BeforeEach
    void setUp() {
        service = new GoogleDocsServiceImpl(tokenStore, restClientBuilder);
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

    // ── createDocument — guard: not connected ────────────────────────────────

    @Test
    void createDocument_noToken_throwsIllegalState() {
        when(tokenStore.findValid("google", "user@test.com", null))
                .thenReturn(Optional.empty());

        assertThatThrownBy(() -> service.createDocument("My Doc", "content", "user@test.com", null))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("not connected");
    }

    // ── readDocument — guard: not connected ──────────────────────────────────

    @Test
    void readDocument_noToken_throwsIllegalState() {
        when(tokenStore.findValid("google", "user@test.com", null))
                .thenReturn(Optional.empty());

        assertThatThrownBy(() ->
                service.readDocument("https://docs.google.com/document/d/abc123/edit", "user@test.com", null))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("not connected");
    }

    // ── token expiry: non-expiring token passes through ───────────────────────

    @Test
    void createDocument_nonExpiringToken_doesNotRefresh() {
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
        assertThatThrownBy(() -> service.createDocument("Title", "Body", "user@test.com", null))
                .isNotInstanceOf(IllegalStateException.class);
    }

    // ── isConnected with orgId ────────────────────────────────────────────────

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

    // ── extractDocId via reflection ───────────────────────────────────────────

    @Test
    void extractDocId_fullUrl_extractsId() throws Exception {
        String id = callExtractDocId("https://docs.google.com/document/d/abc123xyz/edit");
        assertThat(id).isEqualTo("abc123xyz");
    }

    @Test
    void extractDocId_rawId_returnsAsIs() throws Exception {
        String id = callExtractDocId("abc123xyz");
        assertThat(id).isEqualTo("abc123xyz");
    }

    @Test
    void extractDocId_urlWithQueryParams_extractsCorrectly() throws Exception {
        String id = callExtractDocId(
                "https://docs.google.com/document/d/1ABC-xyz_789/edit?usp=sharing");
        assertThat(id).isEqualTo("1ABC-xyz_789");
    }

    @Test
    void extractDocId_bareIdWithSpaces_trimmed() throws Exception {
        String id = callExtractDocId("  docId123  ");
        assertThat(id).isEqualTo("docId123");
    }

    // ── Reflection helpers ────────────────────────────────────────────────────

    private String callExtractDocId(String input) throws Exception {
        Method m = GoogleDocsServiceImpl.class.getDeclaredMethod("extractDocId", String.class);
        m.setAccessible(true);
        return (String) m.invoke(service, input);
    }

}
