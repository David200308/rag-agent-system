package com.agentsystem.connector.crypto;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.jdbc.core.JdbcTemplate;

import java.util.Base64;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
class ConnectorTokenEncryptionMigratorTest {

    @Mock JdbcTemplate jdbc;

    private final ConnectorTokenCipher cipher =
            new ConnectorTokenCipher(Base64.getEncoder().encodeToString(new byte[32]));

    @Test
    void encryptsLegacyPlaintextRows() {
        Map<String, Object> row = new HashMap<>();
        row.put("id", 7L);
        row.put("access_token", "ya29.plain");
        row.put("refresh_token", null);
        when(jdbc.queryForList(anyString(), anyString(), anyString())).thenReturn(List.of(row));
        when(jdbc.update(anyString(), any(), any(), any())).thenReturn(1);

        int n = new ConnectorTokenEncryptionMigrator(cipher, jdbc).migrate();

        assertThat(n).isEqualTo(1);
        ArgumentCaptor<Object> access = ArgumentCaptor.forClass(Object.class);
        verify(jdbc).update(startsWith("UPDATE connector_tokens"), access.capture(), isNull(), eq(7L));
        assertThat((String) access.getValue()).startsWith(ConnectorTokenCipher.PREFIX);
        assertThat(cipher.decrypt((String) access.getValue())).isEqualTo("ya29.plain");
    }

    @Test
    void disabledCipher_doesNotRewriteRows() {
        when(jdbc.queryForObject(anyString(), eq(Integer.class), anyString())).thenReturn(0);

        new ConnectorTokenEncryptionMigrator(new ConnectorTokenCipher(""), jdbc).run(null);

        verify(jdbc, never()).update(anyString(), any(), any(), any());
        verify(jdbc, never()).queryForList(anyString(), anyString(), anyString());
    }

    @Test
    void dbFailure_isNotFatal() {
        when(jdbc.queryForList(anyString(), anyString(), anyString())).thenThrow(new RuntimeException("db down"));

        new ConnectorTokenEncryptionMigrator(cipher, jdbc).run(null); // must not throw
    }
}
