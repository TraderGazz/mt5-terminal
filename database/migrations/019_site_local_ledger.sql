-- Isolated site-only book. Applying the schema does not enable any routes.
BEGIN;
CREATE TABLE IF NOT EXISTS site_local_sessions (
 snapshot_id BIGINT PRIMARY KEY REFERENCES transfer_snapshots(id),
 margin_allocations JSONB NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS site_local_settlements (
 position_id BIGINT PRIMARY KEY REFERENCES transferred_positions(id),
 snapshot_id BIGINT NOT NULL REFERENCES site_local_sessions(snapshot_id),
 account_delta NUMERIC(15,2) NOT NULL,
 broker_delta NUMERIC(15,2) NOT NULL,
 margin_released NUMERIC(15,2) NOT NULL CHECK(margin_released>=0),
 history_ticket BIGINT UNIQUE NOT NULL
);
CREATE SEQUENCE IF NOT EXISTS site_local_ticket_seq START 3000000000000000 MAXVALUE 3999999999999999;
CREATE TABLE IF NOT EXISTS site_local_open_requests (
 snapshot_id BIGINT NOT NULL REFERENCES site_local_sessions(snapshot_id),
 actor TEXT NOT NULL,
 request_key TEXT NOT NULL,
 ticket BIGINT NOT NULL,
 PRIMARY KEY(snapshot_id,actor,request_key)
);
COMMIT;
