package com.agentsystem.travel.flight;

/** Published when a trip's stops or dates are saved; handled once the transaction commits. */
public record TripStopsChanged(String tripId) {}
