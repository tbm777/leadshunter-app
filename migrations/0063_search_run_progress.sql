-- Where the current run of a search started, so the time estimate counts only this run (a resumed search keeps its
-- first started_at): when it started, map areas done and leads counted toward the limit at that moment.
ALTER TABLE searches ADD COLUMN run_at INTEGER;
ALTER TABLE searches ADD COLUMN run_areas INTEGER;
ALTER TABLE searches ADD COLUMN run_got INTEGER;
