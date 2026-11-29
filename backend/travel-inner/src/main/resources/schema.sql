-- ── Travel records ────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS travel_records (
    id            VARCHAR(36)   PRIMARY KEY,
    owner_uuid    VARCHAR(36)   NOT NULL,
    title         VARCHAR(255)  NOT NULL,
    start_date    VARCHAR(10)   NOT NULL,   -- YYYY-MM-DD
    end_date      VARCHAR(10)   NOT NULL,   -- YYYY-MM-DD
    stops_json    TEXT,                     -- JSON array of stops
    expenses_json TEXT,                     -- JSON array of expenses
    notes         TEXT,
    allow_chat    BOOLEAN       NOT NULL DEFAULT FALSE,  -- opt-in: expose this trip to the chat agent
    created_at    TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at    TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_travel_owner (owner_uuid)
);

-- ── Travel files (tickets, bookings, docs attached to a trip) ────────────────
-- Metadata only; bytes live in storage-inner (stored_objects, entity_type TRAVEL_FILE).
-- Deliberately NOT exposed to the chat agent: no chat-visible endpoint reads this table,
-- regardless of the parent trip's allow_chat flag.
CREATE TABLE IF NOT EXISTS travel_files (
    id            VARCHAR(36)   PRIMARY KEY,
    trip_id       VARCHAR(36)   NOT NULL,
    owner_uuid    VARCHAR(36)   NOT NULL,
    object_id     VARCHAR(36)   NOT NULL,   -- storage-inner stored_objects.id
    filename      VARCHAR(255)  NOT NULL,
    category      VARCHAR(64),              -- free-text, user-defined label
    content_type  VARCHAR(128)  NOT NULL,
    size_bytes    BIGINT        NOT NULL,
    created_at    TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_travel_files_trip (trip_id, owner_uuid),
    INDEX idx_travel_files_owner (owner_uuid)
);
