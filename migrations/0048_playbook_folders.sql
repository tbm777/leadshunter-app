-- Playbook folders: a folder is a row in notes with kind = 'folder'; a note inside one has folder_id set to it.
-- No index: the Playbook reads all its notes in one query (at most a few hundred rows), so an index would only add writes.
ALTER TABLE notes ADD COLUMN kind TEXT NOT NULL DEFAULT 'note';
ALTER TABLE notes ADD COLUMN folder_id INTEGER;
