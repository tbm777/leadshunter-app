-- Signals for messages: opening hours (map listing), year founded, chat widget, ad tags (website check).
-- chat and ads: NULL = not looked at yet, '' = looked and none found.
ALTER TABLE leads ADD COLUMN hours TEXT;
ALTER TABLE leads ADD COLUMN founded INTEGER;
ALTER TABLE leads ADD COLUMN chat TEXT;
ALTER TABLE leads ADD COLUMN ads TEXT;
ALTER TABLE leads ADD COLUMN tagmgr INTEGER;
