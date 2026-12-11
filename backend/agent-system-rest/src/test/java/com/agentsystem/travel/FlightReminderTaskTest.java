package com.agentsystem.travel;

import com.agentsystem.connector.service.TelegramService;
import com.agentsystem.notification.NotificationClient;
import com.agentsystem.travel.TravelInnerClient.*;
import com.agentsystem.user.service.UserAccountService;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
class FlightReminderTaskTest {

    @Mock TravelInnerClient client;
    @Mock NotificationClient notifications;
    @Mock TelegramService telegram;
    @Mock UserAccountService users;
    @InjectMocks FlightReminderTask task;

    private FlightReminder reminder(String status) {
        return new FlightReminder("r", "o", "CX725", "2030-01-01", "Hong Kong", "Tokyo", null,
                new FlightDetails(status, "Cathay Pacific", null,
                        new FlightMovement("HKG", null, "1", "23", null,
                                "2030-01-01T09:00+08:00", "2030-01-01T10:00+08:00"), null));
    }

    @Test
    void deliversAndAcks() {
        when(client.claimFlightReminders()).thenReturn(List.of(reminder("Expected")));
        when(users.getEmailByUuid("o")).thenReturn("a@b.c");
        task.deliverDue();
        verify(notifications).sendFlightReminder(eq("a@b.c"), eq("Flight CX725 Hong Kong → Tokyo"), contains("Gate: 23"));
        verify(telegram, never()).sendMessage(any(), any(), any());
        verify(client).ackFlightReminder("r");
    }

    @Test
    void undeliveredReminderIsNotAcked() {
        when(client.claimFlightReminders()).thenReturn(List.of(reminder("Expected")));
        when(users.getEmailByUuid("o")).thenReturn("a@b.c");
        doThrow(new RuntimeException("kafka down")).when(notifications).sendFlightReminder(any(), any(), any());
        task.deliverDue();
        verify(client, never()).ackFlightReminder(any());
    }

    @Test
    void messageShowsDelayAndCancellation() {
        assertThat(FlightReminderTask.message(reminder("Delayed"))).contains("10:00 (scheduled Tue 1 Jan, 09:00) · HKG");
        assertThat(FlightReminderTask.title(reminder("Canceled"))).startsWith("CANCELLED: ");
    }
}
