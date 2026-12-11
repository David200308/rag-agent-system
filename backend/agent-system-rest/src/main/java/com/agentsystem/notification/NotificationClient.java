package com.agentsystem.notification;

import java.util.concurrent.TimeUnit;

import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.stereotype.Component;

/**
 * Publishes notification events consumed by notification-consumer.
 * Topic names must stay in sync with that consumer's @KafkaListener topics.
 */
@Component
public class NotificationClient {

    public static final String TOPIC_OTP = "notifications.otp";
    public static final String TOPIC_WORKFLOW_COMPLETE = "notifications.workflow-complete";

    public static final String TOPIC_FLIGHT_REMINDER = "notifications.flight-reminder";

    private final KafkaTemplate<String, Object> kafkaTemplate;

    public NotificationClient(KafkaTemplate<String, Object> kafkaTemplate) {
        this.kafkaTemplate = kafkaTemplate;
    }

    private record OtpRequestedEvent(String to, String code, int expiryMinutes) {}

    private record WorkflowCompletedEvent(String to, String workflowName, String status, String output) {}

    private record FlightReminderEvent(String to, String title, String message) {}

    /**
     * Send a 6-digit login OTP to {@code to}.
     * Blocks briefly on broker acknowledgment so the login/register request still fails
     * fast if Kafka itself is unreachable; actual email delivery happens asynchronously
     * in the consumer.
     */
    public void sendOtp(String to, String code, int expiryMinutes) {
        try {
            kafkaTemplate.send(TOPIC_OTP, to, new OtpRequestedEvent(to, code, expiryMinutes))
                    .get(5, TimeUnit.SECONDS);
        } catch (Exception e) {
            throw new RuntimeException("Failed to send verification email. Please try again.", e);
        }
    }

    /**
     * Notifies the workflow owner that their run has finished.
     */
    public void sendWorkflowComplete(String to, String workflowName, String status, String output) {
        kafkaTemplate.send(TOPIC_WORKFLOW_COMPLETE, to,
                new WorkflowCompletedEvent(to, workflowName, status, output));
    }

    /** Waits for the broker so the caller can retry a reminder that wasn't accepted. */
    public void sendFlightReminder(String to, String title, String message) {
        try {
            kafkaTemplate.send(TOPIC_FLIGHT_REMINDER, to, new FlightReminderEvent(to, title, message))
                    .get(5, TimeUnit.SECONDS);
        } catch (Exception e) {
            throw new RuntimeException("Failed to queue flight reminder", e);
        }
    }
}
