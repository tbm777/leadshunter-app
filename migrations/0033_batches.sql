-- Batches: every time leads are added to a campaign they form a batch with its own start: with the campaign, on a date,
-- or on hold until you start it. The batch knows the range of outreach row ids its leads were given, so a sending run
-- reads only that range and never scans leads that are waiting in a held batch.
CREATE TABLE IF NOT EXISTS campaign_batches (
  id INTEGER PRIMARY KEY,
  campaign_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  start_at INTEGER,                  -- NULL: sends with the campaign; a time: nothing in it goes out before then
  held INTEGER NOT NULL DEFAULT 0,   -- 1: on hold until you start it
  first_id INTEGER,                  -- lowest and highest outreach id of its leads
  last_id INTEGER,
  added INTEGER NOT NULL DEFAULT 0,  -- leads added
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS campaign_batches_campaign ON campaign_batches (campaign_id);
-- The batch each campaign lead came in with (NULL: added before batches existed). No index: a run finds a batch's leads
-- through its id range on the existing (campaign, status, id) index, so this column costs no extra writes.
ALTER TABLE outreach ADD COLUMN batch_id INTEGER;
