-- Every sender profile of a business that isn't in an avatar yet joins one named after its first name (Maria, Sam, Sara
-- and so on): an avatar of that first name if the business has one, else a new one. Names, emails, phones and sending
-- stay exactly as they are. Profiles with no business stay as they are (an avatar belongs to a business).
INSERT INTO avatars (business_id, first_name, last_name, position, created_at)
  SELECT g.business_id, trim(f.first_name), '', g.base + g.n, CAST(strftime('%s','now') AS INTEGER) * 1000
  FROM (SELECT s.business_id, MIN(s.id) AS first_id,   -- the name is written as on the group's oldest profile
          (SELECT COALESCE(MAX(a.position), 0) FROM avatars a WHERE a.business_id = s.business_id) AS base,
          ROW_NUMBER() OVER (PARTITION BY s.business_id ORDER BY MIN(s.id)) AS n
        FROM senders s
        WHERE s.archived = 0 AND s.avatar_id IS NULL AND trim(s.first_name) != ''
          AND s.business_id IN (SELECT id FROM businesses)
          AND NOT EXISTS (SELECT 1 FROM avatars a WHERE a.business_id = s.business_id AND lower(a.first_name) = lower(trim(s.first_name)))
        GROUP BY s.business_id, lower(trim(s.first_name))) g
  JOIN senders f ON f.id = g.first_id;
UPDATE senders SET avatar_id = (SELECT a.id FROM avatars a WHERE a.business_id = senders.business_id AND lower(a.first_name) = lower(trim(senders.first_name)) ORDER BY a.id LIMIT 1)
  WHERE archived = 0 AND avatar_id IS NULL AND business_id IN (SELECT id FROM businesses)
    AND EXISTS (SELECT 1 FROM avatars a WHERE a.business_id = senders.business_id AND lower(a.first_name) = lower(trim(senders.first_name)));
