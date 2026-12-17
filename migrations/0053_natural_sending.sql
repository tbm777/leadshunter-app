-- Sending looks natural by default: every campaign spreads its forms through the sending hours (one at a time, at uneven
-- gaps) instead of sending the day's limit in one burst, which spam filters flag. "As fast as possible" stays a choice.
UPDATE campaigns SET pace = 'spread' WHERE pace = 'fast';
-- The file for forms that require one is a plain document now (subject, message, the sender's website), not The Bat
-- Marketing's branded PDF with its offer. That design stays available as a choice in a campaign's Settings.
UPDATE campaigns SET file_template = 'plain' WHERE file_template = 'bat-marketing' OR file_template IS NULL;
