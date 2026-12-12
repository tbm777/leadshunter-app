-- All-campaigns daily limit: new default 2,000. A saved 1,000 was the old default, so it moves too.
UPDATE meta SET v = json_set(v, '$.daily_cap', 2000) WHERE k = 'outreach_settings' AND json_extract(v, '$.daily_cap') = 1000;
