-- A batch can have its own sending hours, days and forms per day; NULL means it follows the campaign's. Read only with
-- the batch row (no index), so they cost nothing extra.
ALTER TABLE campaign_batches ADD COLUMN window_start INTEGER;
ALTER TABLE campaign_batches ADD COLUMN window_end INTEGER;
ALTER TABLE campaign_batches ADD COLUMN weekdays TEXT;
ALTER TABLE campaign_batches ADD COLUMN daily_limit INTEGER;
-- Deleted (archived) sender profiles no longer send for anything: variants that used one go back to the campaign's
-- profiles, and a campaign whose main profile was deleted moves to its next profile (or has none, and asks for one).
UPDATE campaign_variants SET sender_id = NULL WHERE sender_id IN (SELECT id FROM senders WHERE archived = 1);
UPDATE campaigns SET
  sender_id = CASE WHEN extra_senders IS NULL THEN NULL ELSE CAST(substr(extra_senders, 1, instr(extra_senders || ',', ',') - 1) AS INTEGER) END,
  extra_senders = CASE WHEN extra_senders IS NULL THEN NULL ELSE NULLIF(substr(extra_senders, instr(extra_senders || ',', ',') + 1), '') END
  WHERE sender_id IN (SELECT id FROM senders WHERE archived = 1);
