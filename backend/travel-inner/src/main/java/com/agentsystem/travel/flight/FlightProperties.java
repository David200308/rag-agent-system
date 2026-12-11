package com.agentsystem.travel.flight;

import org.springframework.boot.context.properties.ConfigurationProperties;

/** AeroDataBox settings; units are the provider's billing units (2 per lookup). */
@ConfigurationProperties(prefix = "flight")
public record FlightProperties(String apiKey, String baseUrl, int monthlyUnits) {
    public boolean enabled() { return apiKey != null && !apiKey.isBlank(); }
}
