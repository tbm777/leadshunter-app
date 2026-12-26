-- Fast pace: how many forms a minute this campaign sends at most (empty: 5, the default in src/pacing.js).
ALTER TABLE campaigns ADD COLUMN per_minute INTEGER;
