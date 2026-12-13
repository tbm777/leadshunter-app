-- The business name as messages use it: cleaned by Workers AI (only removes words) or by the rules. NULL = not cleaned yet.
ALTER TABLE leads ADD COLUMN short_name TEXT;
ALTER TABLE leads ADD COLUMN name_src TEXT;
