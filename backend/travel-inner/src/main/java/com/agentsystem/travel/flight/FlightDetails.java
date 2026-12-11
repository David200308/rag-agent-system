package com.agentsystem.travel.flight;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;

/** The subset of a provider response we keep. Any field may be null: coverage varies by airport. */
@JsonIgnoreProperties(ignoreUnknown = true)
public record FlightDetails(
        String status, String airline, String codeshare,
        String aircraftModel, String aircraftReg,
        Integer distanceKm, Integer durationMinutes,
        Movement departure, Movement arrival) {

    /** Times are ISO-8601 local times carrying the airport's UTC offset. */
    @JsonIgnoreProperties(ignoreUnknown = true)
    public record Movement(
            String iata, String airport, String city,
            String terminal, String gate, String checkInDesk, String baggageBelt,
            String scheduled, String estimated) {

        public String bestTime() { return estimated != null ? estimated : scheduled; }
    }
}
