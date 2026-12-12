-- How a campaign paces its sends: 'fast' (as soon as its limits allow, across parallel runners) or 'spread' (evenly through its sending hours).
ALTER TABLE campaigns ADD COLUMN pace TEXT NOT NULL DEFAULT 'fast';
