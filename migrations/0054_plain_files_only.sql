-- The Bat Marketing PDF design is gone: every campaign that sends a file sends the plain document.
UPDATE campaigns SET file_template = 'plain' WHERE file_template NOT IN ('plain', 'none') OR file_template IS NULL;
