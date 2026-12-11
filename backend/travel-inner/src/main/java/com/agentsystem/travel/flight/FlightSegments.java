package com.agentsystem.travel.flight;

import java.time.LocalDate;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Pattern;

/** Extracts the flights from a trip's stops JSON. */
final class FlightSegments {

    static final int MAX_PER_TRIP = 20;
    static final int MAX_REMIND_HOURS = 168;
    private static final Pattern NUMBER = Pattern.compile("[A-Z0-9]{2,3}\\d{1,4}[A-Z]?");

    record Segment(String number, String date, boolean dateAssumed, String from, String to, Integer remindHours) {
        String key() { return number + "|" + date; }
    }

    private FlightSegments() {}

    /**
     * Flights that have a usable number and date. Trips saved before flights had their own date
     * fall back to the trip's dates, but only where that is a fair guess: the outbound flight
     * (start date) and the flight home (end date). Anything else waits for the user's input.
     */
    static List<Segment> of(List<Map<String, Object>> stops, String startDate, String endDate) {
        Map<String, Segment> out = new LinkedHashMap<>();
        for (int i = 1; i < stops.size(); i++) {
            Map<String, Object> stop = stops.get(i);
            if (stop == null || stops.get(i - 1) == null || !"PLANE".equals(stop.get("transport"))) continue;
            List<Map<?, ?>> transfers = new ArrayList<>();
            if (stop.get("transfers") instanceof List<?> l) {
                for (Object o : l) if (o instanceof Map<?, ?> m) transfers.add(m);
            }
            String fallback = i == 1 ? startDate : i == stops.size() - 1 ? endDate : null;
            String from = str(stops.get(i - 1).get("city"));
            for (int s = 0; s <= transfers.size(); s++) {
                Map<?, ?> seg = s == 0 ? stop : transfers.get(s - 1);
                String to = str(s < transfers.size() ? transfers.get(s).get("city") : stop.get("city"));
                add(out, seg, s == 0 ? fallback : null, from, to);
                from = to;
            }
        }
        return out.values().stream().limit(MAX_PER_TRIP).toList();
    }

    private static void add(Map<String, Segment> out, Map<?, ?> seg, String fallback, String from, String to) {
        String number = normalize(str(seg.get("flightNumber")));
        if (number == null) return;
        String date = validDate(str(seg.get("flightDate")));
        boolean assumed = date == null;
        if (assumed) date = validDate(fallback);
        if (date == null) return;
        Segment s = new Segment(number, date, assumed, from, to, hours(seg.get("flightRemindHours")));
        out.putIfAbsent(s.key(), s);
    }

    static String normalize(String raw) {
        if (raw == null) return null;
        String n = raw.replaceAll("[\\s-]", "").toUpperCase(Locale.ROOT);
        return NUMBER.matcher(n).matches() ? n : null;
    }

    private static String validDate(String s) {
        if (s == null) return null;
        try {
            return LocalDate.parse(s).toString();
        } catch (DateTimeParseException e) {
            return null;
        }
    }

    private static Integer hours(Object o) {
        return o instanceof Number n && n.intValue() >= 1 && n.intValue() <= MAX_REMIND_HOURS ? n.intValue() : null;
    }

    private static String str(Object o) {
        return o instanceof String s && !s.isBlank() ? s.trim() : null;
    }
}
