-- Avatars: the people a business sends as, each with its own emails. "Jessica" can send from 60 addresses; each address
-- stays its own sender profile (with its own daily limit), so campaigns, the robot, the extension and the Manual queue
-- work exactly as before. The avatar's name is written onto each of its profiles, so [Sender First Name] is the avatar's.
-- Existing profiles are kept as they are, with no avatar.
CREATE TABLE IF NOT EXISTS avatars (
  id INTEGER PRIMARY KEY,
  business_id INTEGER,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
ALTER TABLE senders ADD COLUMN avatar_id INTEGER;   -- NULL = no avatar. No index: senders is a small table, read whole.
-- One avatar of a name per business (the app checks first; this stops a double click from making two).
CREATE UNIQUE INDEX IF NOT EXISTS avatars_name ON avatars (business_id, lower(first_name), lower(last_name));
