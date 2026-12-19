-- Spread sending in irregular runs: when a campaign's next run is due (Unix ms). Also the lock that keeps two runs of one
-- campaign from starting at the same moment (the 10-minute check, a resume and new leads arriving together).
ALTER TABLE campaigns ADD COLUMN next_send_at INTEGER;
