package com.agentsystem.connector.crypto;

import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import javax.crypto.Cipher;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.SecureRandom;
import java.util.Base64;

/**
 * Encrypts connector credentials (OAuth access tokens, Telegram chat ids) at rest —
 * in MySQL {@code connector_tokens} via {@link EncryptedStringConverter} and in the
 * Redis cache via {@code ConnectorTokenStore}.
 *
 * Format: {@code enc:v1:} + base64( 12-byte random IV || AES-256-GCM ciphertext+tag ).
 * Values without the prefix are legacy plaintext and are returned unchanged by
 * {@link #decrypt}, so rows written before encryption was enabled keep working until
 * {@link ConnectorTokenEncryptionMigrator} rewrites them at startup.
 *
 * Key: {@code connectors.token-encryption-key} (env CONNECTOR_TOKEN_ENCRYPTION_KEY,
 * Docker secret {@code connector_token_encryption_key}) — base64 of exactly 32 bytes,
 * e.g. {@code openssl rand -base64 32}. A malformed key fails startup. When the key is
 * unset, tokens are stored as plaintext (local dev) and a warning is logged; a stored
 * encrypted value then cannot be read and fails loudly rather than being misused.
 *
 * Losing or changing the key makes every stored token unreadable — users would have to
 * reconnect their connectors. Back the key up with the rest of the secrets.
 */
@Slf4j
@Component
public class ConnectorTokenCipher {

    public static final String PREFIX = "enc:v1:";

    private static final String TRANSFORMATION = "AES/GCM/NoPadding";
    private static final int    IV_BYTES       = 12;
    private static final int    TAG_BITS       = 128;
    private static final int    KEY_BYTES      = 32;

    /**
     * JPA instantiates {@link EncryptedStringConverter} itself (no Spring injection), so the
     * converter reaches the configured cipher through this holder, set when the bean is built.
     */
    private static volatile ConnectorTokenCipher instance;

    private final SecretKey    key;   // null = encryption disabled
    private final SecureRandom random = new SecureRandom();

    public ConnectorTokenCipher(@Value("${connectors.token-encryption-key:}") String base64Key) {
        this.key = parseKey(base64Key);
        if (key == null) {
            log.warn("[ConnectorTokenCipher] connectors.token-encryption-key is not set — connector "
                    + "tokens are stored in PLAINTEXT. Set CONNECTOR_TOKEN_ENCRYPTION_KEY "
                    + "(openssl rand -base64 32) in any non-local deployment.");
        }
        instance = this;
    }

    static ConnectorTokenCipher instance() {
        ConnectorTokenCipher c = instance;
        if (c == null) {
            throw new IllegalStateException("ConnectorTokenCipher used before the Spring context created it");
        }
        return c;
    }

    public boolean isEnabled() {
        return key != null;
    }

    public static boolean isEncrypted(String value) {
        return value != null && value.startsWith(PREFIX);
    }

    /** Encrypts {@code plaintext}; null stays null, and values pass through unchanged when disabled. */
    public String encrypt(String plaintext) {
        if (plaintext == null || key == null || isEncrypted(plaintext)) return plaintext;
        try {
            byte[] iv = new byte[IV_BYTES];
            random.nextBytes(iv);
            Cipher cipher = Cipher.getInstance(TRANSFORMATION);
            cipher.init(Cipher.ENCRYPT_MODE, key, new GCMParameterSpec(TAG_BITS, iv));
            byte[] ct = cipher.doFinal(plaintext.getBytes(StandardCharsets.UTF_8));
            byte[] out = ByteBuffer.allocate(iv.length + ct.length).put(iv).put(ct).array();
            return PREFIX + Base64.getEncoder().encodeToString(out);
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("Connector token encryption failed", e);
        }
    }

    /** Decrypts an {@code enc:v1:} value; legacy plaintext (no prefix) and null are returned unchanged. */
    public String decrypt(String stored) {
        if (!isEncrypted(stored)) return stored;
        if (key == null) {
            throw new IllegalStateException("A connector token is encrypted but "
                    + "connectors.token-encryption-key is not configured");
        }
        try {
            byte[] in = Base64.getDecoder().decode(stored.substring(PREFIX.length()));
            if (in.length <= IV_BYTES) throw new IllegalStateException("Encrypted connector token is truncated");
            Cipher cipher = Cipher.getInstance(TRANSFORMATION);
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(TAG_BITS, in, 0, IV_BYTES));
            byte[] pt = cipher.doFinal(in, IV_BYTES, in.length - IV_BYTES);
            return new String(pt, StandardCharsets.UTF_8);
        } catch (GeneralSecurityException | IllegalArgumentException e) {
            // AEADBadTagException lands here: wrong key, or the value was tampered with.
            throw new IllegalStateException("Could not decrypt connector token "
                    + "(was connectors.token-encryption-key changed?)", e);
        }
    }

    private static SecretKey parseKey(String base64Key) {
        if (base64Key == null || base64Key.isBlank()) return null;
        byte[] raw;
        try {
            raw = Base64.getDecoder().decode(base64Key.strip());
        } catch (IllegalArgumentException e) {
            throw new IllegalStateException("connectors.token-encryption-key is not valid base64", e);
        }
        if (raw.length != KEY_BYTES) {
            throw new IllegalStateException("connectors.token-encryption-key must decode to exactly "
                    + KEY_BYTES + " bytes (got " + raw.length + "); generate one with: openssl rand -base64 32");
        }
        return new SecretKeySpec(raw, "AES");
    }
}
