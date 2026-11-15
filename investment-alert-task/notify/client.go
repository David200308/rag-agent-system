package notify

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net"
	"strconv"
	"strings"
	"time"

	"github.com/segmentio/kafka-go"

	"investment-alert-task/internal/config"
)

// TopicAlertTriggered must stay in sync with notification-consumer's
// EmailEventListener.TOPIC_ALERT_TRIGGERED.
const TopicAlertTriggered = "notifications.alert-triggered"

// typeIDAlertTriggered is written to the __TypeId__ header so Spring's JsonDeserializer
// resolves it via spring.json.type.mapping on the consumer side (see that module's
// application.yml) — mirrors the key agent-system-rest would have used had it produced
// this event itself.
const typeIDAlertTriggered = "alertTriggered"

// TriggerPayload describes a fired alert rule. OwnerUuid is resolved to an email address
// via EmailResolver before publishing — this service never receives raw contact info from
// the DB rows it monitors.
type TriggerPayload struct {
	OwnerUuid string `json:"ownerUuid"`
	OrgId     string `json:"orgId,omitempty"`
	RuleType  string `json:"ruleType"` // "price", "defi", "predict-market"
	RuleID    string `json:"ruleId"`
	Symbol    string `json:"symbol,omitempty"`
	Message   string `json:"message"`
}

// alertTriggeredEvent mirrors notification-consumer's
// EmailEventListener.AlertTriggeredEvent record field-for-field (to, ruleType,
// symbolOrProtocol, message).
type alertTriggeredEvent struct {
	To               string `json:"to"`
	RuleType         string `json:"ruleType"`
	SymbolOrProtocol string `json:"symbolOrProtocol"`
	Message          string `json:"message"`
}

// EmailResolver resolves an owner's UUID to their email address.
type EmailResolver interface {
	GetEmailByOwnerUUID(ownerUUID string) (string, error)
}

// kafkaWriter is the subset of *kafka.Writer used here, so tests can substitute a fake.
type kafkaWriter interface {
	WriteMessages(ctx context.Context, msgs ...kafka.Message) error
	Close() error
}

type Client struct {
	writer      kafkaWriter
	emails      EmailResolver
	ensureTopic func(ctx context.Context) error // nil in tests
}

func NewClient(cfg *config.Config, emails EmailResolver) *Client {
	brokers := strings.Split(cfg.KafkaBootstrapServers, ",")
	c := &Client{
		ensureTopic: func(ctx context.Context) error { return EnsureTopic(ctx, brokers, TopicAlertTriggered) },
		writer: &kafka.Writer{
			Addr:                   kafka.TCP(brokers...),
			Topic:                  TopicAlertTriggered,
			Balancer:               &kafka.LeastBytes{},
			AllowAutoTopicCreation: true,
		},
		emails: emails,
	}
	// Broker auto-creation alone is racy: kafka-go's first produce to a missing topic
	// often fails with "[3] Unknown Topic Or Partition" before the new partition has a
	// leader. Create it explicitly up front (no-op if it already exists).
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if err := c.ensureTopic(ctx); err != nil {
		log.Printf("⚠️  Could not ensure Kafka topic %s at startup (will retry on first alert): %v", TopicAlertTriggered, err)
	} else {
		log.Printf("✅ Kafka topic %s ready", TopicAlertTriggered)
	}
	return c
}

// EnsureTopic creates topic (1 partition, RF 1 — single-broker setup) via the cluster
// controller, retrying while the broker is still starting. An existing topic is success.
func EnsureTopic(ctx context.Context, brokers []string, topic string) error {
	var lastErr error
	for attempt := 0; attempt < 5; attempt++ {
		if attempt > 0 {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(time.Duration(attempt) * 2 * time.Second):
			}
		}
		if lastErr = createTopic(ctx, brokers[0], topic); lastErr == nil {
			return nil
		}
	}
	return lastErr
}

func createTopic(ctx context.Context, broker, topic string) error {
	conn, err := kafka.DialContext(ctx, "tcp", strings.TrimSpace(broker))
	if err != nil {
		return err
	}
	defer conn.Close()
	controller, err := conn.Controller()
	if err != nil {
		return err
	}
	cconn, err := kafka.DialContext(ctx, "tcp", net.JoinHostPort(controller.Host, strconv.Itoa(controller.Port)))
	if err != nil {
		return err
	}
	defer cconn.Close()
	err = cconn.CreateTopics(kafka.TopicConfig{Topic: topic, NumPartitions: 1, ReplicationFactor: 1})
	if err != nil && !errors.Is(err, kafka.TopicAlreadyExists) {
		return err
	}
	return nil
}

// Notify resolves the rule owner's email and publishes a fired-alert event directly to
// Kafka for notification-consumer to deliver.
func (c *Client) Notify(ctx context.Context, p TriggerPayload) error {
	email, err := c.emails.GetEmailByOwnerUUID(p.OwnerUuid)
	if err != nil {
		return fmt.Errorf("resolve owner email: %w", err)
	}
	if email == "" {
		return fmt.Errorf("no email found for owner %s", p.OwnerUuid)
	}

	value, err := json.Marshal(alertTriggeredEvent{
		To:               email,
		RuleType:         p.RuleType,
		SymbolOrProtocol: p.Symbol,
		Message:          p.Message,
	})
	if err != nil {
		return fmt.Errorf("marshal event: %w", err)
	}

	msg := kafka.Message{
		Key:   []byte(email),
		Value: value,
		Headers: []kafka.Header{
			{Key: "__TypeId__", Value: []byte(typeIDAlertTriggered)},
		},
	}
	err = c.writer.WriteMessages(ctx, msg)
	if isUnknownTopic(err) && c.ensureTopic != nil {
		// Topic was missing (e.g. Kafka wasn't up at startup, or its data was wiped): create it and retry once.
		if ensureErr := c.ensureTopic(ctx); ensureErr != nil {
			return fmt.Errorf("%w (creating topic also failed: %v)", err, ensureErr)
		}
		err = c.writer.WriteMessages(ctx, msg)
	}
	return err
}

// isUnknownTopic reports error code 3, either returned directly or inside the
// per-message kafka.WriteErrors slice (which has no Unwrap, so errors.Is can't see it).
func isUnknownTopic(err error) bool {
	if errors.Is(err, kafka.UnknownTopicOrPartition) {
		return true
	}
	var werrs kafka.WriteErrors
	if errors.As(err, &werrs) {
		for _, e := range werrs {
			if errors.Is(e, kafka.UnknownTopicOrPartition) {
				return true
			}
		}
	}
	return false
}

// Close releases the underlying Kafka writer's connections.
func (c *Client) Close() error {
	return c.writer.Close()
}
