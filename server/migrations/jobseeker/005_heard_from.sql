-- How a person heard about SkiledJob, asked at sign-up (one of a fixed list; free text only for "other").
ALTER TABLE users ADD COLUMN IF NOT EXISTS heard_from text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS heard_from_other text;
