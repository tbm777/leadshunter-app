-- Businesses: the brands you do outreach for. Sender profiles and Playbook notes belong to one.
CREATE TABLE IF NOT EXISTS businesses (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
ALTER TABLE senders ADD COLUMN business_id INTEGER;
ALTER TABLE notes ADD COLUMN business_id INTEGER;

INSERT INTO businesses (name, position, created_at) SELECT 'HomePros10', 1, CAST(strftime('%s','now') AS INTEGER) * 1000 WHERE NOT EXISTS (SELECT 1 FROM businesses WHERE name = 'HomePros10');
INSERT INTO businesses (name, position, created_at) SELECT 'The Bat Marketing', 2, CAST(strftime('%s','now') AS INTEGER) * 1000 WHERE NOT EXISTS (SELECT 1 FROM businesses WHERE name = 'The Bat Marketing');

-- Start clean: the old profiles are removed (kept in the database so past sends still show who they came from),
-- and each business gets one sample profile to edit.
UPDATE senders SET archived = 1 WHERE archived = 0;
INSERT INTO senders (label, first_name, last_name, email, phone, company, website, country, business_id, created_at)
  SELECT 'HomePros10 (sample)', 'Sample', 'Sender', 'hello@homepros10.com', '(512) 555-0110', 'HomePros10', 'homepros10.com', 'United States', id, CAST(strftime('%s','now') AS INTEGER) * 1000 FROM businesses WHERE name = 'HomePros10';
INSERT INTO senders (label, first_name, last_name, email, phone, company, website, country, business_id, created_at)
  SELECT 'TBM (sample)', 'Sample', 'Sender', 'hello@thebatmarketing.com', '(512) 555-0120', 'The Bat Marketing', 'thebatmarketing.com', 'United States', id, CAST(strftime('%s','now') AS INTEGER) * 1000 FROM businesses WHERE name = 'The Bat Marketing';

-- Campaigns lose the removed profiles as extra senders (their main profile is kept so their history still shows it).
UPDATE campaigns SET extra_senders = NULL WHERE extra_senders IS NOT NULL;
