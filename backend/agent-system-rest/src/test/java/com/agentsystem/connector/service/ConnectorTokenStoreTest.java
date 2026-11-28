package com.agentsystem.connector.service;

import com.agentsystem.connector.crypto.ConnectorTokenCipher;
import com.agentsystem.connector.entity.ConnectorToken;
import com.agentsystem.connector.repository.ConnectorTokenRepository;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.redis.RedisConnectionFailureException;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ValueOperations;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
class ConnectorTokenStoreTest {

    @Mock ConnectorTokenRepository          tokenRepo;
    @Mock StringRedisTemplate               redis;
    @Mock ValueOperations<String, String>   ops;

    private final ObjectMapper mapper = new ObjectMapper();
    private final ConnectorTokenCipher cipher =
            new ConnectorTokenCipher("MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=");
    private final Clock        clock  = Clock.fixed(Instant.parse("2026-11-15T10:00:00Z"), ZoneOffset.UTC);
    private final LocalDateTime now   = LocalDateTime.now(clock);

    private static final String KEY = ConnectorTokenStore.key("google", "u1", null);

    ConnectorTokenStore store;

    @BeforeEach
    void setUp() {
        store = new ConnectorTokenStore(tokenRepo, redis, mapper, cipher, clock);
        lenient().when(redis.opsForValue()).thenReturn(ops);
    }

    private ConnectorToken token(LocalDateTime expiresAt) {
        return ConnectorToken.builder()
                .ownerUuid("u1").provider("google").accessToken("ya29.abc")
                .tokenType("Bearer").scope("openid").expiresAt(expiresAt).build();
    }

    private String cachedJson(LocalDateTime expiresAt) throws Exception {
        return mapper.writeValueAsString(new ConnectorTokenStore.CachedToken(
                "ya29.cached", "Bearer", "openid", expiresAt.toString()));
    }

    // ── Read path ─────────────────────────────────────────────────────────────

    @Test
    void findValid_redisHit_doesNotTouchMysql() throws Exception {
        when(ops.get(KEY)).thenReturn(cachedJson(now.plusMinutes(30)));

        Optional<ConnectorToken> ct = store.findValid("google", "u1", null);

        assertThat(ct).isPresent();
        assertThat(ct.get().getAccessToken()).isEqualTo("ya29.cached");
        verifyNoInteractions(tokenRepo);
    }

    @Test
    void findValid_redisMiss_fallsBackToMysqlAndRecachesWithRemainingTtl() {
        when(ops.get(KEY)).thenReturn(null);
        when(tokenRepo.findByOwnerUuidAndProviderAndOrgIdIsNull("u1", "google"))
                .thenReturn(Optional.of(token(now.plusMinutes(30))));

        Optional<ConnectorToken> ct = store.findValid("google", "u1", null);

        assertThat(ct).map(ConnectorToken::getAccessToken).contains("ya29.abc");
        ArgumentCaptor<Duration> ttl = ArgumentCaptor.forClass(Duration.class);
        verify(ops).set(eq(KEY), anyString(), ttl.capture());
        assertThat(ttl.getValue()).isEqualTo(Duration.ofMinutes(30).minus(ConnectorTokenStore.EXPIRY_SKEW));
    }

    @Test
    void findValid_redisDown_fallsBackToMysql() {
        when(ops.get(KEY)).thenThrow(new RedisConnectionFailureException("down"));
        when(tokenRepo.findByOwnerUuidAndProviderAndOrgIdIsNull("u1", "google"))
                .thenReturn(Optional.of(token(now.plusMinutes(30))));

        assertThat(store.findValid("google", "u1", null)).isPresent();
    }

    @Test
    void findValid_expiredMysqlRow_deletesRowAndReturnsEmpty() {
        ConnectorToken expired = token(now.minusMinutes(1));
        when(ops.get(KEY)).thenReturn(null);
        when(tokenRepo.findByOwnerUuidAndProviderAndOrgIdIsNull("u1", "google")).thenReturn(Optional.of(expired));

        assertThat(store.findValid("google", "u1", null)).isEmpty();
        verify(tokenRepo).delete(expired);
        verify(ops, never()).set(anyString(), anyString(), any(Duration.class));
    }

    @Test
    void findValid_tokenInsideExpirySkew_treatedAsExpired() {
        when(ops.get(KEY)).thenReturn(null);
        when(tokenRepo.findByOwnerUuidAndProviderAndOrgIdIsNull("u1", "google"))
                .thenReturn(Optional.of(token(now.plusSeconds(30))));

        assertThat(store.findValid("google", "u1", null)).isEmpty();
    }

    @Test
    void findValid_orgScoped_usesOrgKeyAndOrgQuery() {
        String orgKey = ConnectorTokenStore.key("google", "u1", "org-1");
        when(ops.get(orgKey)).thenReturn(null);
        when(tokenRepo.findByOwnerUuidAndProviderAndOrgId("u1", "google", "org-1")).thenReturn(Optional.empty());

        assertThat(store.findValid("google", "u1", "org-1")).isEmpty();
        verify(tokenRepo, never()).findByOwnerUuidAndProviderAndOrgIdIsNull(any(), any());
    }

    @Test
    void requireGoogleAccessToken_missing_throwsReconnectHint() {
        when(ops.get(KEY)).thenReturn(null);
        when(tokenRepo.findByOwnerUuidAndProviderAndOrgIdIsNull("u1", "google")).thenReturn(Optional.empty());

        assertThatThrownBy(() -> store.requireGoogleAccessToken("u1", null))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("connection expired");
    }

    // ── Write path ────────────────────────────────────────────────────────────

    @Test
    void save_persistsToMysqlThenCachesForTokenLifetime() {
        ConnectorToken ct = token(now.plusSeconds(3599));
        when(tokenRepo.save(ct)).thenReturn(ct);

        store.save(ct);

        verify(tokenRepo).save(ct);
        // Cached value carries the encrypted token, not the plaintext one.
        verify(ops).set(eq(KEY), contains(ConnectorTokenCipher.PREFIX),
                eq(Duration.ofSeconds(3599).minus(ConnectorTokenStore.EXPIRY_SKEW)));
    }

    @Test
    void save_noExpiry_cachedWithDefaultTtl() {
        ConnectorToken ct = token(null);
        when(tokenRepo.save(ct)).thenReturn(ct);

        store.save(ct);

        verify(ops).set(eq(KEY), anyString(), eq(ConnectorTokenStore.NO_EXPIRY_CACHE_TTL));
    }

    @Test
    void save_redisDown_stillPersistsToMysql() {
        ConnectorToken ct = token(now.plusHours(1));
        when(tokenRepo.save(ct)).thenReturn(ct);
        doThrow(new RedisConnectionFailureException("down")).when(ops).set(anyString(), anyString(), any(Duration.class));

        assertThat(store.save(ct)).isSameAs(ct);
    }

    @Test
    void evict_deletesRedisKey() {
        store.evict("google", "u1", null);

        verify(redis).delete(KEY);
    }

    @Test
    void purgeExpired_deletesExpiredRows() {
        store.purgeExpired();

        verify(tokenRepo).deleteExpired(now);
    }

    // ── Encryption of the Redis copy ──────────────────────────────────────────

    @Test
    void save_cachesEncryptedAccessToken_neverPlaintext() {
        when(tokenRepo.save(any())).thenAnswer(i -> i.getArgument(0));

        store.save(token(now.plusMinutes(30)));

        ArgumentCaptor<String> json = ArgumentCaptor.forClass(String.class);
        verify(ops).set(eq(KEY), json.capture(), any(Duration.class));
        assertThat(json.getValue()).doesNotContain("ya29.abc").contains(ConnectorTokenCipher.PREFIX);
    }

    @Test
    void findValid_decryptsEncryptedRedisEntry() throws Exception {
        String json = mapper.writeValueAsString(new ConnectorTokenStore.CachedToken(
                cipher.encrypt("ya29.secret"), "Bearer", "openid", now.plusMinutes(30).toString()));
        when(ops.get(KEY)).thenReturn(json);

        assertThat(store.findValid("google", "u1", null))
                .get().extracting(ConnectorToken::getAccessToken).isEqualTo("ya29.secret");
    }
}
