package com.agentsystem.connector.crypto;

import jakarta.persistence.AttributeConverter;
import jakarta.persistence.Converter;

/** Transparently encrypts a String column with {@link ConnectorTokenCipher} (AES-256-GCM). */
@Converter
public class EncryptedStringConverter implements AttributeConverter<String, String> {

    @Override
    public String convertToDatabaseColumn(String attribute) {
        return ConnectorTokenCipher.instance().encrypt(attribute);
    }

    @Override
    public String convertToEntityAttribute(String dbData) {
        return ConnectorTokenCipher.instance().decrypt(dbData);
    }
}
