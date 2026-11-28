package com.agentsystem.connector.service;

import com.agentsystem.connector.crypto.ConnectorTokenCipher;
import com.agentsystem.connector.entity.ConnectorToken;
import com.agentsystem.connector.repository.ConnectorTokenRepository;

import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.time.Clock;
import java.time.Duration;
import java.time.LocalDateTime;
import java.util.Optional;

/**
 * Connector OAuth access tokens: Redis (TTL = token lifetime) in front of MySQL ({@code connector_tokens}).
 *
 * Tokens are never refreshed. When the provider's access token expires (Google: ~1h) the
 * connection is gone and the user has to connect again.
 *
 * Read path: Redis hit → use it. Redis miss (TTL elapsed, restart, eviction, Redis down) →
 * MySQL row; if still valid, re-cache with the remaining lifetime; if expired, delete the row.
 * Redis is best-effort: any Redis error falls through to MySQL.
 */
@Slf4j
@Component
public class ConnectorTokenStore {

    /** v2: access token inside the cached JSON is encrypted. v1 entries (plaintext) are
     *  simply never read again and expire on their own TTL (at most the token lifetime / 1h). */
    static final String KEY_PREFIX = "connector:token:v2:";

    /** A token this close to expiry is treated as already expired, so callers never get one that dies mid-request. */
    static final Duration EXPIRY_SKEW = Duration.ofSeconds(60);

    /** Redis TTL for tokens the provider issued without an expiry (e.g. some Figma responses). */
    static final Duration NO_EXPIRY_CACHE_TTL = Duration.ofHours(1);

    public static final String GOOGLE_NOT_CONNECTED =
            "Google account not connected or connection expired. Visit /mcp to connect again.";

    private final ConnectorTokenRepository tokenRepo;
    private final StringRedisTemplate      redis;
    private final ObjectMapper             objectMapper;
    private final ConnectorTokenCipher     cipher;
    private final Clock                    clock;

    @Autowired
    public ConnectorTokenStore(ConnectorTokenRepository tokenRepo, StringRedisTemplate redis,
                               ObjectMapper objectMapper, ConnectorTokenCipher cipher) {
        this(tokenRepo, redis, objectMapper, cipher, Clock.systemDefaultZone());
    }

    ConnectorTokenStore(ConnectorTokenRepository tokenRepo, StringRedisTemplate redis,
                        ObjectMapper objectMapper, ConnectorTokenCipher cipher, Clock clock) {
        this.tokenRepo    = tokenRepo;
        this.redis        = redis;
        this.objectMapper = objectMapper;
        this.cipher       = cipher;
        this.clock        = clock;
    }

    // ── Reads ─────────────────────────────────────────────────────────────────

    /** The stored token if it is still usable; empty when never connected or expired. */
    public Optional<ConnectorToken> findValid(String provider, String ownerUuid, String orgId) {
        String uuid = ownerUuid != null ? ownerUuid : "";
        LocalDateTime now = LocalDateTime.now(clock);

        ConnectorToken cached = fromRedis(provider, uuid, orgId);
        if (cached != null && isUsable(cached, now)) return Optional.of(cached);

        Optional<ConnectorToken> row = orgId != null
                ? tokenRepo.findByOwnerUuidAndProviderAndOrgId(uuid, provider, orgId)
                : tokenRepo.findByOwnerUuidAndProviderAndOrgIdIsNull(uuid, provider);
        if (row.isEmpty()) return Optional.empty();

        ConnectorToken ct = row.get();
        if (!isUsable(ct, now)) {
            log.info("[ConnectorTokenStore] {} token for {} orgId={} expired at {}; removing it",
                    provider, uuid, orgId, ct.getExpiresAt());
            tokenRepo.delete(ct);
            evict(provider, uuid, orgId);
            return Optional.empty();
        }
        toRedis(ct, now);
        return Optional.of(ct);
    }

    /** Access token for the Google API calls; throws with a reconnect hint when missing or expired. */
    public String requireGoogleAccessToken(String ownerUuid, String orgId) {
        return findValid("google", ownerUuid, orgId)
                .map(ConnectorToken::getAccessToken)
                .orElseThrow(() -> new IllegalStateException(GOOGLE_NOT_CONNECTED));
    }

    /** True when the token is usable at {@code now}: no expiry, or expiry beyond the safety skew. */
    public static boolean isUsable(ConnectorToken ct, LocalDateTime now) {
        return ct.getExpiresAt() == null || ct.getExpiresAt().isAfter(now.plus(EXPIRY_SKEW));
    }

    // ── Writes ────────────────────────────────────────────────────────────────

    /** Persist to MySQL (source of truth), then cache in Redis for the token's remaining lifetime. */
    public ConnectorToken save(ConnectorToken token) {
        ConnectorToken saved = tokenRepo.save(token);
        toRedis(saved, LocalDateTime.now(clock));
        return saved;
    }

    /** Drop the Redis entry. MySQL rows are deleted by the caller. */
    public void evict(String provider, String ownerUuid, String orgId) {
        try {
            redis.delete(key(provider, ownerUuid != null ? ownerUuid : "", orgId));
        } catch (Exception e) {
            log.debug("[ConnectorTokenStore] Redis delete skipped: {}", e.getMessage());
        }
    }

    /** Hourly sweep of expired rows. Redis entries expire on their own. */
    @Scheduled(fixedDelay = 3_600_000)
    void purgeExpired() {
        int n = tokenRepo.deleteExpired(LocalDateTime.now(clock));
        if (n > 0) log.info("[ConnectorTokenStore] Purged {} expired connector tokens", n);
    }

    // ── Redis ─────────────────────────────────────────────────────────────────

    record CachedToken(String accessToken, String tokenType, String scope, String expiresAt) {}

    static String key(String provider, String uuid, String orgId) {
        return KEY_PREFIX + provider + ":" + (orgId != null ? orgId : "-") + ":" + uuid;
    }

    private ConnectorToken fromRedis(String provider, String uuid, String orgId) {
        try {
            String json = redis.opsForValue().get(key(provider, uuid, orgId));
            if (json == null) return null;
            CachedToken c = objectMapper.readValue(json, CachedToken.class);
            return ConnectorToken.builder()
                    .ownerUuid(uuid)
                    .provider(provider)
                    .orgId(orgId)
                    .accessToken(cipher.decrypt(c.accessToken()))
                    .tokenType(c.tokenType())
                    .scope(c.scope())
                    .expiresAt(c.expiresAt() != null ? LocalDateTime.parse(c.expiresAt()) : null)
                    .build();
        } catch (Exception e) {
            log.debug("[ConnectorTokenStore] Redis read skipped: {}", e.getMessage());
            return null;
        }
    }

    private void toRedis(ConnectorToken ct, LocalDateTime now) {
        Duration ttl = ct.getExpiresAt() != null
                ? Duration.between(now, ct.getExpiresAt()).minus(EXPIRY_SKEW)
                : NO_EXPIRY_CACHE_TTL;
        if (ttl.isNegative() || ttl.isZero()) return;
        try {
            String json = objectMapper.writeValueAsString(new CachedToken(
                    cipher.encrypt(ct.getAccessToken()), ct.getTokenType(), ct.getScope(),
                    ct.getExpiresAt() != null ? ct.getExpiresAt().toString() : null));
            redis.opsForValue().set(key(ct.getProvider(), ct.getOwnerUuid() != null ? ct.getOwnerUuid() : "",
                    ct.getOrgId()), json, ttl);
        } catch (Exception e) {
            log.debug("[ConnectorTokenStore] Redis write skipped: {}", e.getMessage());
        }
    }
}
