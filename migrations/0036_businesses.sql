-- Businesses: sender profiles and Playbook notes belong to one. Everything made so far belongs to The Bat Marketing (id 1).
-- business_id is added with DEFAULT 1, so existing rows read as The Bat Marketing without being rewritten (no row writes).
-- file_template: the branded file a form upload gets for this business; NULL = a plain page with just the message.
-- No indexes: a handful of businesses, and profiles and notes are always read whole and grouped in the app.
CREATE TABLE IF NOT EXISTS businesses (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  file_template TEXT,
  created_at INTEGER NOT NULL
);
INSERT INTO businesses (id, name, file_template, created_at)
  SELECT 1, 'The Bat Marketing', 'bat-marketing', CAST(strftime('%s', 'now') AS INTEGER) * 1000
  WHERE NOT EXISTS (SELECT 1 FROM businesses WHERE id = 1);
ALTER TABLE senders ADD COLUMN business_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE notes ADD COLUMN business_id INTEGER NOT NULL DEFAULT 1;
