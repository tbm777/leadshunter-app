-- The Manual queue lists its forms newest first. Its old index (by campaign) made each load read every waiting form and
-- its lead, then sort them all: about three rows per waiting form, every time the queue reloaded. This index holds the
-- same forms (only the ones waiting for you) in the order the queue shows them, so a load reads only the forms it lists.
-- It replaces outreach_manual: the same rows, so no extra writes; per-campaign lookups use outreach_campaign.
DROP INDEX IF EXISTS outreach_manual;
CREATE INDEX IF NOT EXISTS outreach_manual_recent ON outreach (updated_at) WHERE status = 'manual';
