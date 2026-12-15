-- Fresh start (approved by the owner on 2026-12-15, after a full backup of all 22,827 leads in KV, key
-- backup:leads-backup-2026-12-15.csv): every lead goes, live and hidden. Dropping the table costs no rows written
-- (measured on Cloudflare: a 2,000-row table with an index dropped for 0 rows written), where deleting row by row would
-- have used the whole free daily allowance. Campaigns, lists, Playbook, businesses, profiles, settings and search
-- history stay.
DROP TABLE IF EXISTS leads;
CREATE TABLE leads (
  id INTEGER PRIMARY KEY,
  seq INTEGER NOT NULL,
  place_id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  category TEXT,
  industry_id INTEGER,
  address TEXT,
  city TEXT,
  region TEXT,
  postal TEXT,
  country TEXT,
  lat REAL,
  lon REAL,
  phone TEXT,
  phone_e164 TEXT,
  website TEXT,
  domain TEXT,
  rating REAL,
  reviews INTEGER NOT NULL DEFAULT 0,
  maps_url TEXT,
  closed INTEGER NOT NULL DEFAULT 0,
  site_status INTEGER NOT NULL DEFAULT 3,  -- 0 loads 1 slow 2 down 3 not checked 4 no website 5 blocked 6 parked 7 social page
  site_ms INTEGER,
  form_status INTEGER NOT NULL DEFAULT 3,  -- 0 open form 1 captcha 2 none found 3 not checked 4 needs browser check
  form_url TEXT,
  captcha TEXT,
  platform TEXT,
  email TEXT,
  checked_at INTEGER,
  status INTEGER NOT NULL DEFAULT 0,       -- 0 new 1 in campaign 2 contacted 3 do not contact 4 replied
  notes TEXT,
  search_id INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  hours TEXT,
  founded INTEGER,
  chat TEXT,
  ads TEXT,
  tagmgr INTEGER,
  short_name TEXT,
  name_src TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS leads_seq ON leads (seq);
CREATE INDEX IF NOT EXISTS leads_domain ON leads (domain) WHERE domain IS NOT NULL;
CREATE INDEX IF NOT EXISTS leads_phone ON leads (phone_e164) WHERE phone_e164 IS NOT NULL;
CREATE INDEX IF NOT EXISTS leads_search_check ON leads (search_id, checked_at);
CREATE INDEX IF NOT EXISTS leads_replied ON leads (id) WHERE status = 4;
CREATE INDEX IF NOT EXISTS leads_dnc ON leads (id) WHERE status = 3;
CREATE INDEX IF NOT EXISTS leads_directory ON leads (id) WHERE site_status = 7;
CREATE INDEX IF NOT EXISTS leads_unnamed ON leads (id) WHERE short_name IS NULL AND deleted = 0;

-- Rows that pointed at leads (none are sent history: there are no campaigns), and the clean-up markers.
DELETE FROM outreach_events;
DELETE FROM outreach;
DELETE FROM list_leads;
DELETE FROM lead_purges;
DELETE FROM meta WHERE k = 'erase_hidden_before';

-- Every browser starts its list over on its next sync, and a saved snapshot from before is ignored.
UPDATE meta SET v = CAST(CAST(v AS INTEGER) + 1 AS TEXT) WHERE k = 'seq';
INSERT OR REPLACE INTO meta (k, v) SELECT 'purge_floor', v FROM meta WHERE k = 'seq';
