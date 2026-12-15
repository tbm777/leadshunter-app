-- Reset the Engine scorecard on the Usage page (asked for by the owner on 2026-12-15, after the leads fresh start):
-- it now counts only runs and test results from after this moment. Nothing is deleted; older run records stay for the
-- Diagnose tool and drop out of the 7-day window on their own. One row written.
INSERT INTO meta (k, v) VALUES ('score_from', CAST(CAST(strftime('%s', 'now') AS INTEGER) * 1000 AS TEXT))
  ON CONFLICT(k) DO UPDATE SET v = excluded.v;
