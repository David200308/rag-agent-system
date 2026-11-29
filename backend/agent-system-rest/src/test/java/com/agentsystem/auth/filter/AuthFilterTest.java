package com.agentsystem.auth.filter;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.agentsystem.auth.AuthInnerClient;
import com.agentsystem.auth.AuthProperties;
import jakarta.servlet.FilterChain;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.io.PrintWriter;
import java.io.StringWriter;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
class AuthFilterTest {

    @Mock AuthInnerClient    authInnerClient;
    @Mock HttpServletRequest request;
    @Mock HttpServletResponse response;
    @Mock FilterChain        chain;

    AuthFilter filterEnabled;
    AuthFilter filterDisabled;

    @BeforeEach
    void setUp() {
        AuthProperties enabled  = new AuthProperties(true);
        AuthProperties disabled = new AuthProperties(false);
        filterEnabled  = new AuthFilter(enabled,  authInnerClient, new ObjectMapper());
        filterDisabled = new AuthFilter(disabled, authInnerClient, new ObjectMapper());
    }

    // ── shouldNotFilter ────────────────────────────────────────────────────────

    @Test
    void shouldNotFilter_authDisabled_alwaysTrue() {
        // No stub needed — enabled=false causes immediate return before URI is read
        assertThat(filterDisabled.shouldNotFilter(request)).isTrue();
    }

    @Test
    void shouldNotFilter_authPath_true() {
        when(request.getRequestURI()).thenReturn("/api/v1/auth/request-otp");
        assertThat(filterEnabled.shouldNotFilter(request)).isTrue();
    }

    @Test
    void shouldNotFilter_sharePath_false() {
        // Share routes are JWT-optional (see doFilterInternal_sharePath_* tests below),
        // not fully exempt — the filter must still run to attach identity when a token is present.
        when(request.getRequestURI()).thenReturn("/api/v1/share/abc123");
        assertThat(filterEnabled.shouldNotFilter(request)).isFalse();
    }

    @Test
    void shouldNotFilter_schedulerPath_true() {
        when(request.getRequestURI()).thenReturn("/api/v1/scheduler/trigger");
        assertThat(filterEnabled.shouldNotFilter(request)).isTrue();
    }

    @Test
    void shouldNotFilter_actuatorPathOnApiPort_false() {
        // Actuator is served on the management port; on the API port it is not exempt.
        when(request.getRequestURI()).thenReturn("/actuator/health");
        assertThat(filterEnabled.shouldNotFilter(request)).isFalse();
    }

    @Test
    void shouldNotFilter_swaggerPath_true() {
        when(request.getRequestURI()).thenReturn("/swagger-ui/index.html");
        assertThat(filterEnabled.shouldNotFilter(request)).isTrue();
    }

    @Test
    void shouldNotFilter_apiDocsPath_true() {
        when(request.getRequestURI()).thenReturn("/v3/api-docs/swagger-config");
        assertThat(filterEnabled.shouldNotFilter(request)).isTrue();
    }

    @Test
    void shouldNotFilter_mcpPath_true() {
        when(request.getRequestURI()).thenReturn("/mcp/sse");
        assertThat(filterEnabled.shouldNotFilter(request)).isTrue();
    }

    @Test
    void shouldNotFilter_protectedAgentPath_false() {
        when(request.getRequestURI()).thenReturn("/api/v1/agent/query");
        assertThat(filterEnabled.shouldNotFilter(request)).isFalse();
    }

    // ── doFilterInternal ───────────────────────────────────────────────────────

    private static final String USER_UUID = "11111111-1111-1111-1111-111111111111";

    private static AuthInnerClient.ValidateResult personal(String userUuid, String email) {
        return new AuthInnerClient.ValidateResult(true, userUuid, email, "PERSONAL", null);
    }

    private static AuthInnerClient.ValidateResult team(String userUuid, String email, String orgId) {
        return new AuthInnerClient.ValidateResult(true, userUuid, email, "TEAM", orgId);
    }

    @Test
    void doFilterInternal_validToken_setsAllAttributesAndContinues() throws Exception {
        when(request.getRequestURI()).thenReturn("/api/v1/agent/query");
        when(request.getHeader("Authorization")).thenReturn("Bearer valid-token");
        when(authInnerClient.validate("valid-token")).thenReturn(personal(USER_UUID, "user@example.com"));

        filterEnabled.doFilterInternal(request, response, chain);

        verify(request).setAttribute("authenticatedUserUuid", USER_UUID);
        verify(request).setAttribute("authenticatedEmail", "user@example.com");
        verify(request).setAttribute("authenticatedMode", "PERSONAL");
        verify(request).setAttribute("authenticatedOrgId", null);
        verify(chain).doFilter(request, response);
        verify(response, never()).setStatus(anyInt());
    }

    @Test
    void doFilterInternal_teamToken_setsOrgIdAttribute() throws Exception {
        when(request.getRequestURI()).thenReturn("/api/v1/agent/query");
        when(request.getHeader("Authorization")).thenReturn("Bearer team-token");
        when(authInnerClient.validate("team-token")).thenReturn(team(USER_UUID, "user@example.com", "skyproton"));

        filterEnabled.doFilterInternal(request, response, chain);

        verify(request).setAttribute("authenticatedEmail", "user@example.com");
        verify(request).setAttribute("authenticatedMode", "TEAM");
        verify(request).setAttribute("authenticatedOrgId", "skyproton");
        verify(chain).doFilter(request, response);
    }

    @Test
    void doFilterInternal_missingAuthHeader_returns401() throws Exception {
        when(request.getRequestURI()).thenReturn("/api/v1/agent/query");
        when(request.getHeader("Authorization")).thenReturn(null);
        when(authInnerClient.validate(null))
                .thenReturn(new AuthInnerClient.ValidateResult(false, null, null, null, null));
        when(response.getWriter()).thenReturn(new PrintWriter(new StringWriter()));

        filterEnabled.doFilterInternal(request, response, chain);

        verify(response).setStatus(HttpServletResponse.SC_UNAUTHORIZED);
        verify(chain, never()).doFilter(any(), any());
    }

    @Test
    void doFilterInternal_invalidToken_returns401() throws Exception {
        when(request.getRequestURI()).thenReturn("/api/v1/agent/query");
        when(request.getHeader("Authorization")).thenReturn("Bearer bad-token");
        when(authInnerClient.validate("bad-token"))
                .thenReturn(new AuthInnerClient.ValidateResult(false, null, null, null, null));
        when(response.getWriter()).thenReturn(new PrintWriter(new StringWriter()));

        filterEnabled.doFilterInternal(request, response, chain);

        verify(response).setStatus(HttpServletResponse.SC_UNAUTHORIZED);
        verify(chain, never()).doFilter(any(), any());
    }

    @Test
    void doFilterInternal_connectorPath_noToken_returns401() throws Exception {
        // Anonymous connector calls used to fall through to a shared "" owner bucket.
        when(request.getRequestURI()).thenReturn("/api/v1/connectors/google/calendar/events");
        when(request.getHeader("Authorization")).thenReturn(null);
        when(authInnerClient.validate(null))
                .thenReturn(new AuthInnerClient.ValidateResult(false, null, null, null, null));
        when(response.getWriter()).thenReturn(new PrintWriter(new StringWriter()));

        filterEnabled.doFilterInternal(request, response, chain);

        verify(response).setStatus(HttpServletResponse.SC_UNAUTHORIZED);
        verify(chain, never()).doFilter(any(), any());
    }

    @Test
    void doFilterInternal_telegramConfig_noToken_allowsThrough() throws Exception {
        when(request.getRequestURI()).thenReturn("/api/v1/connectors/telegram/config");
        when(request.getHeader("Authorization")).thenReturn(null);
        when(authInnerClient.validate(null))
                .thenReturn(new AuthInnerClient.ValidateResult(false, null, null, null, null));

        filterEnabled.doFilterInternal(request, response, chain);

        verify(chain).doFilter(request, response);
        verify(response, never()).setStatus(anyInt());
    }

    @Test
    void doFilterInternal_connectorPath_validToken_setsAllAttributesAndAllows() throws Exception {
        when(request.getRequestURI()).thenReturn("/api/v1/connectors/google/docs");
        when(request.getHeader("Authorization")).thenReturn("Bearer valid-token");
        when(authInnerClient.validate("valid-token")).thenReturn(personal(USER_UUID, "user@example.com"));

        filterEnabled.doFilterInternal(request, response, chain);

        verify(request).setAttribute("authenticatedEmail", "user@example.com");
        verify(request).setAttribute("authenticatedMode", "PERSONAL");
        verify(chain).doFilter(request, response);
    }

    @Test
    void doFilterInternal_sharePath_noToken_allowsThrough() throws Exception {
        when(request.getRequestURI()).thenReturn("/api/v1/share/tok-abc");
        when(request.getHeader("Authorization")).thenReturn(null);
        when(authInnerClient.validate(null))
                .thenReturn(new AuthInnerClient.ValidateResult(false, null, null, null, null));

        filterEnabled.doFilterInternal(request, response, chain);

        verify(chain).doFilter(request, response);
        verify(response, never()).setStatus(anyInt());
        verify(request, never()).setAttribute(eq("authenticatedUserUuid"), any());
    }

    @Test
    void doFilterInternal_sharePath_validToken_setsAllAttributesAndAllows() throws Exception {
        when(request.getRequestURI()).thenReturn("/api/v1/share/tok-abc");
        when(request.getHeader("Authorization")).thenReturn("Bearer valid-token");
        when(authInnerClient.validate("valid-token")).thenReturn(personal(USER_UUID, "user@example.com"));

        filterEnabled.doFilterInternal(request, response, chain);

        verify(request).setAttribute("authenticatedUserUuid", USER_UUID);
        verify(request).setAttribute("authenticatedEmail", "user@example.com");
        verify(chain).doFilter(request, response);
        verify(response, never()).setStatus(anyInt());
    }
}
