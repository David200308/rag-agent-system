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

-- ── Travel memories (photo album per trip) ───────────────────────────────────
-- Bytes live in storage-inner (entity_type TRAVEL_MEMORY): the uploaded original plus
-- browser-generated JPEG thumb/preview, and an optional Live Photo .mov.
-- taken_date/taken_time are only ever what the user typed — never defaulted or read
-- from EXIF. Never exposed to the chat agent.
CREATE TABLE IF NOT EXISTS travel_memories (
    id                     VARCHAR(36)   PRIMARY KEY,
    trip_id                VARCHAR(36)   NOT NULL,
    owner_uuid             VARCHAR(36)   NOT NULL,
    original_object_id     VARCHAR(36)   NOT NULL,
    original_filename      VARCHAR(255)  NOT NULL,
    original_content_type  VARCHAR(64)   NOT NULL,
    original_size          BIGINT        NOT NULL,
    thumb_object_id        VARCHAR(36),
    preview_object_id      VARCHAR(36),
    video_object_id        VARCHAR(36),
    video_size             BIGINT,
    width                  INT,
    height                 INT,
    caption                TEXT,
    location               VARCHAR(200),
    taken_date             VARCHAR(10),   -- YYYY-MM-DD, user-entered only
    taken_time             VARCHAR(5),    -- HH:mm, user-entered only
    created_at             TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_travel_memories_trip (trip_id, owner_uuid)
);

-- ── Travel shares (owner grants another registered user access to one trip) ──
-- Basic info (detail + transport) is always visible to a grantee; expense, memories and
-- files are each opt-in. permission READ = view only, WRITE = may also edit the trip's
-- basic info and every shared section. Grantees can never delete the trip, change its
-- shares or toggle allow_chat, and shared trips are never visible to a grantee's chat.
CREATE TABLE IF NOT EXISTS travel_shares (
    id              VARCHAR(36)   PRIMARY KEY,
    trip_id         VARCHAR(36)   NOT NULL,
    owner_uuid      VARCHAR(36)   NOT NULL,
    owner_email     VARCHAR(255),
    grantee_uuid    VARCHAR(36)   NOT NULL,
    grantee_email   VARCHAR(255)  NOT NULL,
    permission      VARCHAR(8)    NOT NULL DEFAULT 'READ',   -- READ | WRITE
    share_expense   BOOLEAN       NOT NULL DEFAULT FALSE,
    share_memories  BOOLEAN       NOT NULL DEFAULT FALSE,
    share_files     BOOLEAN       NOT NULL DEFAULT FALSE,
    created_at      TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at      TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uk_travel_share_grantee (trip_id, grantee_uuid),
    INDEX idx_travel_shares_grantee (grantee_uuid)
);

-- ── Flight details (looked up from AeroDataBox) ───────────────────────────────
-- One row per upcoming flight in a trip, derived from the flight numbers in stops_json.
-- details_json is provider data: looked up once when the flight is added, again when the user
-- presses Refresh, and cleared 7 days after the last lookup (the provider's caching limit).
CREATE TABLE IF NOT EXISTS travel_flights (
    id               VARCHAR(36)   PRIMARY KEY,
    trip_id          VARCHAR(36)   NOT NULL,
    owner_uuid       VARCHAR(36)   NOT NULL,
    flight_number    VARCHAR(10)   NOT NULL,   -- normalized, e.g. CX725
    flight_date      VARCHAR(10)   NOT NULL,   -- YYYY-MM-DD, local date at the departure airport
    date_assumed     BOOLEAN       NOT NULL DEFAULT FALSE,  -- inferred from the trip dates
    from_city        VARCHAR(255),
    to_city          VARCHAR(255),
    remind_hours     INT,                      -- NULL = no reminder
    status           VARCHAR(16)   NOT NULL DEFAULT 'PENDING',  -- PENDING | OK | NOT_FOUND
    details_json     TEXT,
    departure_utc    TIMESTAMP     NULL,       -- best known departure time
    last_attempt_at  TIMESTAMP     NULL,
    fetched_at       TIMESTAMP     NULL,       -- last successful lookup
    claimed_at       TIMESTAMP     NULL,       -- reminder delivery lease
    reminder_sent_at TIMESTAMP     NULL,
    UNIQUE KEY uk_travel_flight (trip_id, flight_number, flight_date),
    INDEX idx_travel_flights_departure (departure_utc)
);

-- Monthly AeroDataBox spend, so the free quota is never exceeded.
CREATE TABLE IF NOT EXISTS flight_api_usage (
    month  CHAR(7)  PRIMARY KEY,   -- YYYY-MM (UTC)
    units  INT      NOT NULL DEFAULT 0
);
