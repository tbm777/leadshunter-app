-- No more warm-up. Each sender profile has a plain daily limit (40 by default), and a campaign's daily limit is, by
-- default, the total of its profiles' limits (daily_limit 0 = automatic). A number you type replaces the automatic one.
UPDATE senders SET daily_max = 40 WHERE daily_max IS NULL OR daily_max <= 0;
UPDATE campaigns SET daily_limit = 0 WHERE status != 'archived';
