-- Postgres schema (also runs on embedded PGlite for local development and tests).
-- All timestamps are stored in UTC; the dashboard converts them to Asia/Kolkata.

CREATE TABLE IF NOT EXISTS stores (
  id                  SERIAL PRIMARY KEY,
  store_name          TEXT NOT NULL,
  shop_domain         TEXT NOT NULL UNIQUE,
  client_id           TEXT NOT NULL,
  token_reference     TEXT,            -- AES-256-GCM encrypted client secret; NULL once disconnected
  installation_status TEXT NOT NULL DEFAULT 'connected',
  connected_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Inbox and queue. The unique constraint makes ingestion idempotent.
CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id                SERIAL PRIMARY KEY,
  store_id          INTEGER NOT NULL REFERENCES stores(id),
  source            TEXT NOT NULL,     -- 'shopify' or 'deployment'
  topic             TEXT NOT NULL,
  delivery_id       TEXT NOT NULL,
  payload           TEXT,              -- cleared once processed
  triggered_at      TIMESTAMPTZ,
  received_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  processing_status TEXT NOT NULL DEFAULT 'pending',  -- pending | processed | dead
  retry_count       INTEGER NOT NULL DEFAULT 0,
  next_attempt_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  error_summary     TEXT,
  UNIQUE (store_id, source, delivery_id)
);

CREATE TABLE IF NOT EXISTS activities (
  id                  SERIAL PRIMARY KEY,
  store_id            INTEGER NOT NULL REFERENCES stores(id),
  source_event_id     TEXT NOT NULL,
  category            TEXT NOT NULL,
  resource_type       TEXT NOT NULL,
  resource_id         TEXT,
  resource_name       TEXT,
  action              TEXT NOT NULL,
  description         TEXT NOT NULL,
  actor_id            TEXT,
  actor_name          TEXT,
  actor_type          TEXT NOT NULL DEFAULT 'unknown',  -- staff | app | deployment | unknown
  actor_note          TEXT,
  source              TEXT NOT NULL,
  changed_fields      JSONB,
  previous_values     JSONB,
  updated_values      JSONB,
  diff_note           TEXT,            -- why before/after values are missing
  out_of_order        BOOLEAN NOT NULL DEFAULT FALSE,
  event_timestamp_utc TIMESTAMPTZ NOT NULL,
  received_at_utc     TIMESTAMPTZ NOT NULL,
  UNIQUE (store_id, source_event_id)
);

CREATE INDEX IF NOT EXISTS activities_store_time ON activities (store_id, event_timestamp_utc DESC);
CREATE INDEX IF NOT EXISTS activities_time ON activities (event_timestamp_utc DESC);

-- Last known state of each resource, used to work out what changed.
CREATE TABLE IF NOT EXISTS snapshots (
  store_id          INTEGER NOT NULL REFERENCES stores(id),
  resource_type     TEXT NOT NULL,
  resource_id       TEXT NOT NULL,
  data              JSONB NOT NULL,
  source_updated_at TIMESTAMPTZ,
  PRIMARY KEY (store_id, resource_type, resource_id)
);
