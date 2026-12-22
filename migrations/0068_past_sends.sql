-- Who each business already wrote to, kept when the campaign itself is deleted. Before, deleting a campaign erased its sends:
-- another campaign of the same business could write to those people again, and its profiles' daily counts started over.
-- Written only when a sent row leaves a campaign.
CREATE TABLE IF NOT EXISTS past_sends (
  lead_id INTEGER NOT NULL,
  sender_id INTEGER NOT NULL,
  sent_at INTEGER NOT NULL,
  PRIMARY KEY (lead_id, sender_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS past_sends_day ON past_sends (sent_at);
