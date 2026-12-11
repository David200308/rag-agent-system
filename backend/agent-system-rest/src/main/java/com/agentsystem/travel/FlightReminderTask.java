package com.agentsystem.travel;

import com.agentsystem.connector.service.TelegramService;
import com.agentsystem.notification.NotificationClient;
import com.agentsystem.travel.TravelInnerClient.FlightDetails;
import com.agentsystem.travel.TravelInnerClient.FlightMovement;
import com.agentsystem.travel.TravelInnerClient.FlightReminder;
import com.agentsystem.user.service.UserAccountService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.util.List;
import java.util.Locale;

/**
 * Delivers due flight reminders to the trip owner by email, and Telegram when connected.
 * travel-inner decides what is due and leases each reminder to one caller, so running several
 * instances is safe. A reminder that couldn't be delivered isn't acked and is retried.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class FlightReminderTask {

    private static final DateTimeFormatter TIME = DateTimeFormatter.ofPattern("EEE d MMM, HH:mm", Locale.ENGLISH);

    private final TravelInnerClient  client;
    private final NotificationClient notifications;
    private final TelegramService    telegram;
    private final UserAccountService users;

    @Scheduled(initialDelay = 60_000, fixedDelay = 300_000)
    public void deliverDue() {
        List<FlightReminder> due;
        try {
            due = client.claimFlightReminders();
        } catch (RuntimeException e) {
            log.warn("[FlightReminderTask] could not fetch due reminders: {}", e.getMessage());
            return;
        }
        for (FlightReminder r : due) {
            try {
                if (deliver(r)) client.ackFlightReminder(r.id());
            } catch (RuntimeException e) {
                log.warn("[FlightReminderTask] reminder {} failed: {}", r.id(), e.getMessage());
            }
        }
    }

    /** True once at least one channel accepted it. */
    private boolean deliver(FlightReminder r) {
        String title = title(r);
        String message = message(r);
        boolean sent = false;
        try {
            String email = users.getEmailByUuid(r.ownerUuid());
            if (email != null) {
                notifications.sendFlightReminder(email, title, message);
                sent = true;
            }
        } catch (RuntimeException e) {
            log.warn("[FlightReminderTask] email for {} failed: {}", r.id(), e.getMessage());
        }
        try {
            if (telegram.isConnected(r.ownerUuid(), null)) {
                telegram.sendMessage(r.ownerUuid(), null, "✈ " + title + "\n\n" + message);
                sent = true;
            }
        } catch (RuntimeException e) {
            log.warn("[FlightReminderTask] Telegram for {} failed: {}", r.id(), e.getMessage());
        }
        return sent;
    }

    static String title(FlightReminder r) {
        String route = r.fromCity() != null && r.toCity() != null ? " " + r.fromCity() + " → " + r.toCity() : "";
        String status = r.details() != null ? r.details().status() : null;
        String flag = "Canceled".equals(status) ? "CANCELLED: " : "CanceledUncertain".equals(status) ? "May be cancelled: " : "";
        return flag + "Flight " + r.flightNumber() + route;
    }

    static String message(FlightReminder r) {
        StringBuilder sb = new StringBuilder();
        FlightDetails d = r.details();
        if (d != null) {
            movement(sb, "Departs", d.departure());
            movement(sb, "Arrives", d.arrival());
            line(sb, "Airline", d.airline());
            line(sb, "Aircraft", d.aircraftModel());
        } else {
            line(sb, "Date", r.flightDate());
            if (r.departureUtc() != null) {
                long hours = Math.max(1, Math.round(Duration.between(Instant.now(), r.departureUtc()).toMinutes() / 60.0));
                line(sb, "Departs", "in about " + hours + (hours == 1 ? " hour" : " hours"));
            }
        }
        sb.append("\nTimes are local. Check the airport screens for last-minute changes.");
        return sb.toString();
    }

    private static void movement(StringBuilder sb, String label, FlightMovement m) {
        if (m == null) return;
        String scheduled = time(m.scheduled());
        String estimated = time(m.estimated());
        String when = estimated != null ? estimated : scheduled;
        if (estimated != null && scheduled != null && !estimated.equals(scheduled)) when += " (scheduled " + scheduled + ")";
        String place = m.iata() != null ? m.iata() : m.airport();
        line(sb, label, when == null ? place : place == null ? when : when + " · " + place);
        line(sb, "  Terminal", m.terminal());
        line(sb, "  Check-in desk", m.checkInDesk());
        line(sb, "  Gate", m.gate());
    }

    private static void line(StringBuilder sb, String label, String value) {
        if (value != null && !value.isBlank()) sb.append(label).append(": ").append(value).append('\n');
    }

    private static String time(String iso) {
        if (iso == null) return null;
        try {
            return OffsetDateTime.parse(iso).format(TIME);
        } catch (DateTimeParseException e) {
            return null;
        }
    }
}
