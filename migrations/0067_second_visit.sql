-- December 22: two sending machines were shown stand-in pages by many sites, and the robot recorded "no form" (or "too slow")
-- at sites whose form was seen when they were scraped. Nothing was sent to them: they get the one more visit new runs now give.
UPDATE outreach SET status = 'queued', reason = 'second-try', job_id = NULL, attempt_at = NULL, updated_at = CAST(strftime('%s','now') AS INTEGER) * 1000
WHERE status = 'manual' AND step = 1 AND sent_at IS NULL AND reason IN ('no-form', 'site-too-slow') AND attempt_at >= CAST(strftime('%s', '2026-12-22 08:00:00') AS INTEGER) * 1000
  AND campaign_id IN (SELECT id FROM campaigns WHERE status IN ('active', 'paused') AND COALESCE(mode, 'auto') = 'auto')
  AND lead_id IN (SELECT id FROM leads WHERE form_status = 0 AND status NOT IN (3, 4));
