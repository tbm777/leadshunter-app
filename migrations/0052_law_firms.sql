-- Law Firms as an industry (asked for by the owner on 2026-12-15). One row written; nothing else changes.
-- Terms best-first: searches start with the first two. Accepted categories are the Google Maps categories law offices
-- use (main or secondary); a category nobody uses never excludes anyone, and a name that says law, lawyer, attorney or
-- legal is kept whatever its category (public/shared/normalize.js). Added at the end of your order; drag it to move it.
-- Skipped when an industry with one of these names already exists (for example one added by hand in the app).
INSERT INTO industries (name, terms, categories, position, created_at)
SELECT 'Law Firms', '["law firm", "attorney", "lawyer"]',
  '["Law firm", "Lawyer", "Attorney", "Legal services", "Personal injury attorney", "Family law attorney", "Divorce lawyer", "Criminal justice attorney", "Estate planning attorney", "Civil law attorney", "Trial attorney", "Bankruptcy attorney", "Immigration attorney", "Employment attorney", "Real estate attorney", "Tax attorney", "DUI attorney"]',
  (SELECT COALESCE(MAX(position), 0) + 1 FROM industries), CAST(strftime('%s','now') AS INTEGER) * 1000
WHERE NOT EXISTS (SELECT 1 FROM industries WHERE lower(name) IN ('law firms', 'law firm', 'lawyers', 'attorneys', 'law offices'));
