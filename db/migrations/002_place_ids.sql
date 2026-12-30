-- Google place ids for saved places, used to show their photos. Safe to run more than once.
-- Run: node scripts/migrate.mjs db/migrations/002_place_ids.sql
-- or paste this file into the Neon SQL Editor.
-- NULL means not looked up yet, and an empty string means Google had no match.

ALTER TABLE been_there ADD COLUMN IF NOT EXISTS place_id TEXT;
ALTER TABLE wish_list ADD COLUMN IF NOT EXISTS place_id TEXT;
