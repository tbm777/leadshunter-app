-- Forms in flight for one campaign are found through outreach_campaign (campaign_id, status), so this second small index
-- only cost two extra rows written for every form sent.
DROP INDEX IF EXISTS outreach_sending;
