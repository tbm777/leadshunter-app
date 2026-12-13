-- One-time: search 79 was continued with "Get more" before searches saved their map areas, so it only checked the leads it
-- had left. Mark it so its card says that, instead of "searched the whole area". Later searches save their areas.
UPDATE searches SET params = json_set(params, '$.mapless', json('true'))
  WHERE id = 79 AND kind = 'search' AND json_extract(params, '$.circles') IS NULL;
