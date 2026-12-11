-- A campaign can send as several sender profiles: sender_id is the first, extra_senders the rest ("12,15"), NULL for none.
-- Leads are shared evenly between them as they're sent, so each profile stays within its own warm-up. No index: it's only
-- read with the campaign row.
ALTER TABLE campaigns ADD COLUMN extra_senders TEXT;
