package com.agentsystem.auth.filter;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.agentsystem.auth.AuthInnerClient;
import com.agentsystem.auth.AuthProperties;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;
import java.util.Map;

/**
 * Guards all API endpoints when {@code auth.enabled=true}.
 *
 * Exempt paths (always allowed):
 *  - /api/v1/auth/**     (login endpoints)
 *  - /actuator/**        (health checks)
 *  - /v3/api-docs/**     (Swagger)
 *  - /swagger-ui/**
 *  - /mcp/**             (MCP SSE transport)
 *
 * /api/v1/share/** is JWT-optional rather than exempt: a share link must be readable
 * anonymously (EVERYONE access), but a WHITELIST-restricted share needs to know who the
 * caller actually is, so a present token is still validated and its identity attached —
 * the request just isn't blocked when no token is given. Same pattern as connector routes.
 *
 * Expects:  Authorization: Bearer <JWT>
 *
 * JWT validation itself now happens in auth-inner (single source of truth, shared with
 * the Go scheduler and any future internal caller) — this filter just calls its
 * /internal/validate endpoint via AuthInnerClient instead of validating locally.
 */
@Slf4j
@Component
@Order(1)
@RequiredArgsConstructor
public class AuthFilter extends OncePerRequestFilter {

    private final AuthProperties  authProperties;
    private final AuthInnerClient authInnerClient;
    private final ObjectMapper    objectMapper;

    @Override
    protected boolean shouldNotFilter(HttpServletRequest request) {
        if (!authProperties.enabled()) return true;

        String path = request.getRequestURI();
        return path.startsWith("/api/v1/auth/")
            || path.startsWith("/api/v1/scheduler/")         // service-key auth, not JWT
            || path.matches(".*/connectors/[^/]+/exchange")  // server-to-server OAuth exchange
            || path.startsWith("/actuator/")
            || path.startsWith("/v3/api-docs")
            || path.startsWith("/swagger-ui")
            || path.startsWith("/mcp/");
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request,
                                    HttpServletResponse response,
                                    FilterChain chain)
            throws ServletException, IOException {

        String path  = request.getRequestURI();
        String token = extractToken(request);
        var    result = authInnerClient.validate(token);
        String email  = result.valid() ? result.email() : null;

        // Share routes are JWT-optional: a valid token tells us who to check against a
        // WHITELIST, but an EVERYONE share must stay readable anonymously.
        // Connector routes are NOT optional (except the public bot-username lookup): they
        // read/write per-user OAuth tokens, and an anonymous caller used to fall through to
        // a shared empty-string owner bucket — any token stored there (e.g. a connect
        // completed after the session cookie lapsed) was usable by every anonymous caller.
        // The OAuth /exchange callback is exempted in shouldNotFilter and identifies the
        // user via the server-side OAuth state instead.
        boolean isPublicConnectorPath = path.equals("/api/v1/connectors/telegram/config");
        boolean isSharePath           = path.startsWith("/api/v1/share/");

        if (email == null && !isPublicConnectorPath && !isSharePath) {
            log.warn("[AuthFilter] Rejected unauthenticated request to {}", path);
            response.setStatus(HttpServletResponse.SC_UNAUTHORIZED);
            response.setContentType("application/json");
            response.getWriter().write(
                    objectMapper.writeValueAsString(Map.of("error", "Unauthorized")));
            return;
        }

        if (result.valid()) {
            request.setAttribute("authenticatedUserUuid", result.userUuid());
            request.setAttribute("authenticatedEmail", email);
            request.setAttribute("authenticatedMode",  result.mode());
            request.setAttribute("authenticatedOrgId", result.orgId());
        }
        chain.doFilter(request, response);
    }

    private String extractToken(HttpServletRequest request) {
        String header = request.getHeader("Authorization");
        if (header != null && header.startsWith("Bearer ")) {
            return header.substring(7);
        }
        return null;
    }
}
