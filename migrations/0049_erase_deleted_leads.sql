-- Deleting a lead now erases it for good (a business you reached keeps a small hidden record, see deleteLeads).
-- 1. Erase markers: browsers read these on sync to drop erased leads. Old ones are pruned after 90 days.
CREATE TABLE IF NOT EXISTS lead_purges (
  seq INTEGER PRIMARY KEY,   -- sync number, from the same counter as leads.seq
  id INTEGER NOT NULL,       -- the erased lead's id
  at INTEGER NOT NULL
);
INSERT OR IGNORE INTO meta (k, v) VALUES ('purge_floor', '0');

-- 2. One-time clean-up (approved by the owner on 2026-12-15, after a full backup): every lead hidden before now gets erased.
--    None of them was really contacted (their Contacted marks came from test runs), so those marks are cleared first.
--    The erasing itself runs in the daily background job, a few thousand rows a day, because deleting all ~21,800 rows
--    at once would use up the free plan's 100,000 rows written for the day (each index entry counts as a written row).
--    Browsers never keep hidden leads, so no erase markers are needed for these.
UPDATE leads SET status = 0 WHERE deleted = 1 AND status = 2 AND id NOT IN (SELECT lead_id FROM outreach WHERE sent_at IS NOT NULL);
INSERT OR REPLACE INTO meta (k, v) VALUES ('erase_hidden_before', CAST(CAST(strftime('%s','now') AS INTEGER) * 1000 AS TEXT));

-- 3. Clear the test Contacted marks on live leads that never had a message sent, so deleting them erases them fully.
--    New sync numbers above the counter so every browser picks up the change.
UPDATE leads SET status = 0, updated_at = CAST(strftime('%s','now') AS INTEGER) * 1000,
  seq = (SELECT CAST(v AS INTEGER) FROM meta WHERE k = 'seq') + id
  WHERE deleted = 0 AND status = 2 AND id NOT IN (SELECT lead_id FROM outreach WHERE sent_at IS NOT NULL);
UPDATE meta SET v = CAST((SELECT MAX(seq) FROM leads) AS TEXT) WHERE k = 'seq' AND (SELECT MAX(seq) FROM leads) > CAST(v AS INTEGER);
