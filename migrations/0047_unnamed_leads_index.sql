-- The scheduled name cleaner (cleanPendingNames, every 10 minutes) looks for leads without a cleaned name:
--   WHERE short_name IS NULL AND deleted = 0 ORDER BY (status = 1) DESC, id DESC LIMIT ?
-- With no index it read every lead on every run (about 22k rows, ~3M rows a day) even when every name was already cleaned.
-- This small index holds only the leads still waiting for a name, so a run reads just those (none, once all are cleaned).
CREATE INDEX IF NOT EXISTS leads_unnamed ON leads (id) WHERE short_name IS NULL AND deleted = 0;
