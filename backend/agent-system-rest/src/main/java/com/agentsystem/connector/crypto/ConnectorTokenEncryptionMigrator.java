package com.agentsystem.connector.crypto;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.Map;

/**
 * One-time, idempotent startup pass that encrypts {@code connector_tokens} rows written
 * before encryption was enabled. Goes through JDBC rather than JPA: the converter already
 * hands JPA decrypted values, so re-saving an entity would look unchanged and never
 * be flushed.
 *
 * Failures are logged, never fatal — unmigrated rows still read fine as legacy plaintext
 * and the next startup retries them.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class ConnectorTokenEncryptionMigrator implements ApplicationRunner {

    private static final String LIKE_ENCRYPTED = ConnectorTokenCipher.PREFIX + "%";

    private final ConnectorTokenCipher cipher;
    private final JdbcTemplate         jdbc;

    @Override
    public void run(ApplicationArguments args) {
        try {
            if (!cipher.isEnabled()) {
                Integer encrypted = jdbc.queryForObject(
                        "SELECT COUNT(*) FROM connector_tokens WHERE access_token LIKE ?",
                        Integer.class, LIKE_ENCRYPTED);
                if (encrypted != null && encrypted > 0) {
                    log.error("[ConnectorTokenEncryption] {} connector token(s) are encrypted but "
                            + "connectors.token-encryption-key is not set — those connectors will fail "
                            + "until the original key is configured again.", encrypted);
                }
                return;
            }
            migrate();
        } catch (Exception e) {
            log.warn("[ConnectorTokenEncryption] Plaintext token migration skipped: {}", e.getMessage());
        }
    }

    int migrate() {
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT id, access_token, refresh_token FROM connector_tokens "
                        + "WHERE access_token NOT LIKE ? "
                        + "OR (refresh_token IS NOT NULL AND refresh_token NOT LIKE ?)",
                LIKE_ENCRYPTED, LIKE_ENCRYPTED);
        int migrated = 0;
        for (Map<String, Object> row : rows) {
            String access  = (String) row.get("access_token");
            String refresh = (String) row.get("refresh_token");
            migrated += jdbc.update(
                    "UPDATE connector_tokens SET access_token = ?, refresh_token = ? WHERE id = ?",
                    cipher.encrypt(access), cipher.encrypt(refresh), row.get("id"));
        }
        if (migrated > 0) {
            log.info("[ConnectorTokenEncryption] Encrypted {} legacy plaintext connector token row(s)", migrated);
        }
        return migrated;
    }
}
