BEGIN;
ALTER TABLE site_local_sessions ADD COLUMN IF NOT EXISTS admin_offsets JSONB NOT NULL DEFAULT '{}'::jsonb;
CREATE TABLE IF NOT EXISTS site_local_admin_audit (
 id BIGSERIAL PRIMARY KEY,
 snapshot_id BIGINT NOT NULL REFERENCES transfer_snapshots(id),
 actor TEXT NOT NULL,
 action TEXT NOT NULL,
 before_data JSONB NOT NULL,
 after_data JSONB NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE site_local_sessions ADD COLUMN IF NOT EXISTS history_reference NUMERIC(18,2);
UPDATE site_local_sessions SET history_reference=(
 SELECT COALESCE(SUM(profit+swap+commission),0) FROM trades
 WHERE ticket<0 AND count_in_balance AND deal_type IN ('buy','sell','balance','withdrawal')
)+(SELECT COALESCE(SUM(delta),0) FROM closed_trade_edits)
WHERE history_reference IS NULL;
COMMIT;
