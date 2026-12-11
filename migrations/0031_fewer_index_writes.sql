-- Fewer index writes on outreach (Cloudflare counts each index entry a write touches as one more row written).
-- outreach_campaign_status_order is the same index as outreach_campaign: SQLite adds the row id to every index, so
-- (campaign_id, status) is already (campaign_id, status, id). outreach_to_review repeats outreach_review exactly.
DROP INDEX IF EXISTS outreach_campaign_status_order;
DROP INDEX IF EXISTS outreach_to_review;
-- Most rows never belong to a run or a test run, so these only need the rows that do (queries always ask for one job).
DROP INDEX IF EXISTS outreach_job;
CREATE INDEX IF NOT EXISTS outreach_job ON outreach (job_id) WHERE job_id IS NOT NULL;
DROP INDEX IF EXISTS outreach_test;
CREATE INDEX IF NOT EXISTS outreach_test ON outreach (test_job) WHERE test_job IS NOT NULL;
