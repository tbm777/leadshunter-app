-- The Playbook starts with two example notes per business (and nothing else). Edit or delete them freely.
DELETE FROM notes;
INSERT INTO notes (title, subject, body, memo, tag, pinned, position, business_id, created_at, updated_at)
SELECT 'More booked jobs', 'Quick question about [Company Name]',
  'Hi [Company Name] team,

I help home service companies in [City] get more booked jobs from homeowners who are already searching for them.

Would it be worth a quick 10-minute call this week to see if it fits?

Best,
[Your name]
HomePros10',
  'First touch. Short and local.', 'ready', 0, 1, id, CAST(strftime('%s','now') AS INTEGER) * 1000, CAST(strftime('%s','now') AS INTEGER) * 1000
FROM businesses WHERE name = 'HomePros10';
INSERT INTO notes (title, subject, body, memo, tag, pinned, position, business_id, created_at, updated_at)
SELECT 'Friendly follow-up', 'Following up, [Company Name]',
  'Hi again,

Just following up on my note from last week. If more jobs in [City] would help this season, I''m happy to share how it works.

Thanks,
[Your name]
HomePros10',
  'Send 3–4 business days after the first message.', 'flow', 0, 2, id, CAST(strftime('%s','now') AS INTEGER) * 1000, CAST(strftime('%s','now') AS INTEGER) * 1000
FROM businesses WHERE name = 'HomePros10';
INSERT INTO notes (title, subject, body, memo, tag, pinned, position, business_id, created_at, updated_at)
SELECT 'Website refresh pitch', 'Quick idea for [Company Name]',
  'Hi [Company Name] team,

I spotted a few quick wins on your website that could bring you more calls: a faster mobile page and a clearer "Get a quote" button.

Want me to send over a short video with the ideas? No cost.

Best,
[Your name]
The Bat Marketing',
  'For contractors with dated sites.', 'ready', 0, 3, id, CAST(strftime('%s','now') AS INTEGER) * 1000, CAST(strftime('%s','now') AS INTEGER) * 1000
FROM businesses WHERE name = 'The Bat Marketing';
INSERT INTO notes (title, subject, body, memo, tag, pinned, position, business_id, created_at, updated_at)
SELECT 'Missed calls angle', 'Missed calls at [Company Name]?',
  'Hi [Company Name] team,

When a homeowner calls and nobody picks up, they usually call the next contractor on the list. We set up instant text-back so those callers stay with you.

Open to a quick look at how it would work for you?

Best,
[Your name]
The Bat Marketing',
  'Works well for busy crews that miss calls on the job.', 'idea', 0, 4, id, CAST(strftime('%s','now') AS INTEGER) * 1000, CAST(strftime('%s','now') AS INTEGER) * 1000
FROM businesses WHERE name = 'The Bat Marketing';
