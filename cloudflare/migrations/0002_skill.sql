-- Which agent accounts on each machine have the usage-limits skill.
ALTER TABLE machines ADD COLUMN skill_json TEXT;
