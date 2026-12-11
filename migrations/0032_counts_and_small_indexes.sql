-- Fewer rows read on every page and every 10-minute background run.
--
-- 1. Per-campaign counts (leads per status, follow-ups scheduled), kept up to date by triggers as outreach rows change.
--    The campaign pages, the Manual queue badge and the health alerts read a few count rows instead of counting every lead
--    in every campaign each time. Each status change costs one or two extra small writes.
CREATE TABLE IF NOT EXISTS outreach_counts (
  campaign_id INTEGER NOT NULL,
  k TEXT NOT NULL,                 -- an outreach status, or '@next' for follow-ups scheduled (next_at set)
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (campaign_id, k)
) WITHOUT ROWID;
DELETE FROM outreach_counts;
INSERT INTO outreach_counts (campaign_id, k, n) SELECT campaign_id, status, COUNT(*) FROM outreach GROUP BY campaign_id, status;
INSERT INTO outreach_counts (campaign_id, k, n) SELECT campaign_id, '@next', COUNT(*) FROM outreach WHERE next_at IS NOT NULL GROUP BY campaign_id;

CREATE TRIGGER IF NOT EXISTS outreach_counts_insert AFTER INSERT ON outreach
BEGIN
  INSERT INTO outreach_counts (campaign_id, k, n) VALUES (new.campaign_id, new.status, 1) ON CONFLICT (campaign_id, k) DO UPDATE SET n = n + 1;
  INSERT INTO outreach_counts (campaign_id, k, n) SELECT new.campaign_id, '@next', 1 WHERE new.next_at IS NOT NULL ON CONFLICT (campaign_id, k) DO UPDATE SET n = n + 1;
END;

CREATE TRIGGER IF NOT EXISTS outreach_counts_delete AFTER DELETE ON outreach
BEGIN
  UPDATE outreach_counts SET n = n - 1 WHERE campaign_id = old.campaign_id AND k = old.status;
  UPDATE outreach_counts SET n = n - 1 WHERE old.next_at IS NOT NULL AND campaign_id = old.campaign_id AND k = '@next';
END;

CREATE TRIGGER IF NOT EXISTS outreach_counts_status AFTER UPDATE OF status, campaign_id ON outreach
WHEN old.status IS NOT new.status OR old.campaign_id IS NOT new.campaign_id
BEGIN
  UPDATE outreach_counts SET n = n - 1 WHERE campaign_id = old.campaign_id AND k = old.status;
  INSERT INTO outreach_counts (campaign_id, k, n) VALUES (new.campaign_id, new.status, 1) ON CONFLICT (campaign_id, k) DO UPDATE SET n = n + 1;
END;

CREATE TRIGGER IF NOT EXISTS outreach_counts_next AFTER UPDATE OF next_at, campaign_id ON outreach
WHEN (old.next_at IS NULL) != (new.next_at IS NULL) OR (old.campaign_id IS NOT new.campaign_id AND (old.next_at IS NOT NULL OR new.next_at IS NOT NULL))
BEGIN
  UPDATE outreach_counts SET n = n - 1 WHERE old.next_at IS NOT NULL AND campaign_id = old.campaign_id AND k = '@next';
  INSERT INTO outreach_counts (campaign_id, k, n) SELECT new.campaign_id, '@next', 1 WHERE new.next_at IS NOT NULL ON CONFLICT (campaign_id, k) DO UPDATE SET n = n + 1;
END;

-- 2. Small indexes for the few leads a sending run has to skip (do not contact, directory pages) and for search names.
--    Without them every robot run and every follow-up check read the whole leads table.
CREATE INDEX IF NOT EXISTS leads_dnc ON leads (id) WHERE status = 3;
CREATE INDEX IF NOT EXISTS leads_directory ON leads (id) WHERE site_status = 7;
CREATE INDEX IF NOT EXISTS searches_lead_searches ON searches (id) WHERE kind != 'outreach';
