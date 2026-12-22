-- Why the robot couldn't send this lead's form, kept when the lead leaves its campaign (campaign deleted, batch or lead
-- removed). Without it the lead went back to New, and the next campaign spent its first runs on forms that had already failed.
ALTER TABLE leads ADD COLUMN robot_fail TEXT;
