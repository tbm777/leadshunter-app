-- Your own controls per sender profile: a daily maximum, and "already warmed up" to skip the four-week warm-up.
ALTER TABLE senders ADD COLUMN daily_max INTEGER;                 -- NULL = no limit of its own
ALTER TABLE senders ADD COLUMN warmed INTEGER NOT NULL DEFAULT 0;  -- 1 = an established email: no warm-up
