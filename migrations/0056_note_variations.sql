-- Playbook variations: a note can hold more versions of its subject and message besides its own (the first one).
-- A JSON list of { subject, body }, at most 9. Existing notes start with none, so nothing about them changes.
ALTER TABLE notes ADD COLUMN variations TEXT NOT NULL DEFAULT '[]';
