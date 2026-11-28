package com.agentsystem.connector.crypto;

import org.junit.jupiter.api.Test;

import java.util.Base64;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class ConnectorTokenCipherTest {

    private static final String KEY   = Base64.getEncoder().encodeToString(new byte[32]);
    private static final String OTHER = Base64.getEncoder().encodeToString("0123456789abcdef0123456789abcdef".getBytes());

    private final ConnectorTokenCipher cipher = new ConnectorTokenCipher(KEY);

    @Test
    void roundTrip() {
        String enc = cipher.encrypt("ya29.secret-token");
        assertThat(enc).startsWith(ConnectorTokenCipher.PREFIX).doesNotContain("ya29");
        assertThat(cipher.decrypt(enc)).isEqualTo("ya29.secret-token");
    }

    @Test
    void randomIv_sameInputGivesDifferentCiphertext() {
        assertThat(cipher.encrypt("x")).isNotEqualTo(cipher.encrypt("x"));
    }

    @Test
    void nullStaysNull() {
        assertThat(cipher.encrypt(null)).isNull();
        assertThat(cipher.decrypt(null)).isNull();
    }

    @Test
    void legacyPlaintext_passesThroughDecrypt() {
        assertThat(cipher.decrypt("ya29.legacy")).isEqualTo("ya29.legacy");
    }

    @Test
    void alreadyEncrypted_notDoubleEncrypted() {
        String enc = cipher.encrypt("t");
        assertThat(cipher.encrypt(enc)).isEqualTo(enc);
    }

    @Test
    void wrongKey_failsInsteadOfReturningGarbage() {
        String enc = cipher.encrypt("t");
        assertThatThrownBy(() -> new ConnectorTokenCipher(OTHER).decrypt(enc))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("Could not decrypt");
    }

    @Test
    void tamperedCiphertext_fails() {
        String enc = cipher.encrypt("token");
        byte[] raw = Base64.getDecoder().decode(enc.substring(ConnectorTokenCipher.PREFIX.length()));
        raw[raw.length - 1] ^= 1;
        String tampered = ConnectorTokenCipher.PREFIX + Base64.getEncoder().encodeToString(raw);
        assertThatThrownBy(() -> cipher.decrypt(tampered)).isInstanceOf(IllegalStateException.class);
    }

    @Test
    void disabled_storesPlaintextButRefusesEncryptedValues() {
        ConnectorTokenCipher disabled = new ConnectorTokenCipher("");
        assertThat(disabled.isEnabled()).isFalse();
        assertThat(disabled.encrypt("t")).isEqualTo("t");
        String enc = cipher.encrypt("t");
        assertThatThrownBy(() -> disabled.decrypt(enc))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("not configured");
    }

    @Test
    void malformedKey_failsStartup() {
        assertThatThrownBy(() -> new ConnectorTokenCipher("too-short"))
                .isInstanceOf(IllegalStateException.class);
        assertThatThrownBy(() -> new ConnectorTokenCipher(Base64.getEncoder().encodeToString(new byte[16])))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("32 bytes");
    }

    @Test
    void keyWithTrailingNewline_accepted() {
        // Docker secret files usually end with a newline.
        assertThat(new ConnectorTokenCipher(KEY + "\n").isEnabled()).isTrue();
    }

    @Test
    void converter_usesConfiguredCipher() {
        ConnectorTokenCipher c = new ConnectorTokenCipher(KEY); // registers itself for the converter
        EncryptedStringConverter conv = new EncryptedStringConverter();
        String db = conv.convertToDatabaseColumn("chat-123");
        assertThat(db).startsWith(ConnectorTokenCipher.PREFIX);
        assertThat(conv.convertToEntityAttribute(db)).isEqualTo("chat-123");
        assertThat(c.decrypt(db)).isEqualTo("chat-123");
    }
}
