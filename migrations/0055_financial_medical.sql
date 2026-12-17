-- Financial Advisors and Medical Practices as industries (asked for by the owner on 2026-12-17). Two rows written; nothing else changes.
-- Terms best-first: searches start with the first two, and the others can be ticked in the search form, so Medical Practices
-- can be searched one specialty at a time. Accepted categories are the Google Maps categories these businesses use (main or
-- secondary); a category nobody uses never excludes anyone. A name that clearly says the trade is also kept, and big
-- operators are left out whatever their category: hospitals, health systems, urgent care, labs and chains for Medical
-- Practices, banks for Financial Advisors (public/shared/normalize.js). Added at the end of your order; drag to move them.
-- Each is skipped when an industry with one of its names already exists (for example one added by hand in the app).
INSERT INTO industries (name, terms, categories, position, created_at)
SELECT 'Financial Advisors', '["financial advisor", "financial planner", "wealth management", "retirement planning", "investment advisor"]',
  '["Financial planner", "Financial consultant", "Financial advisor", "Investment service", "Investment company", "Retirement planning service", "Wealth management service", "Financial broker"]',
  (SELECT COALESCE(MAX(position), 0) + 1 FROM industries), CAST(strftime('%s','now') AS INTEGER) * 1000
WHERE NOT EXISTS (SELECT 1 FROM industries WHERE lower(name) IN ('financial advisors', 'financial advisor', 'financial planners', 'financial planner', 'wealth management'));

INSERT INTO industries (name, terms, categories, position, created_at)
SELECT 'Medical Practices', '["family doctor", "internal medicine doctor", "pediatrician", "dermatologist", "concierge doctor", "gynecologist", "endocrinologist", "allergist", "rheumatologist", "gastroenterologist", "cardiologist", "ENT doctor", "urologist", "psychiatrist", "podiatrist", "plastic surgeon", "sports medicine doctor", "pain management doctor"]',
  '["Doctor", "Medical clinic", "Medical office", "Family practice physician", "General practitioner", "Internist", "Pediatrician", "Dermatologist", "Pediatric dermatologist", "Gynecologist", "Obstetrician-gynecologist", "Women''s health clinic", "Endocrinologist", "Diabetologist", "Allergist", "Immunologist", "Rheumatologist", "Gastroenterologist", "Cardiologist", "Otolaryngologist", "Urologist", "Nephrologist", "Pulmonologist", "Neurologist", "Geriatrician", "Psychiatrist", "Child psychiatrist", "Podiatrist", "Plastic surgeon", "Cosmetic surgeon", "Hand surgeon", "Orthopedic surgeon", "Sports medicine physician", "Physiatrist", "Pain management physician", "Men''s health physician"]',
  (SELECT COALESCE(MAX(position), 0) + 1 FROM industries), CAST(strftime('%s','now') AS INTEGER) * 1000
WHERE NOT EXISTS (SELECT 1 FROM industries WHERE lower(name) IN ('medical practices', 'medical practice', 'doctors', 'physicians', 'medical clinics', 'clinics'));
