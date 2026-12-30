-- Group rooms, moved here from Redis. Safe to run more than once.
-- Run: node scripts/migrate.mjs db/migrations/001_rooms.sql
-- or paste this file into the Neon SQL Editor.

CREATE TABLE IF NOT EXISTS rooms (
  code TEXT PRIMARY KEY,
  data JSONB NOT NULL,                         -- settings, spots, round, final choice
  people JSONB NOT NULL DEFAULT '{}'::jsonb,   -- voterId -> name and answers
  votes JSONB NOT NULL DEFAULT '{}'::jsonb,    -- "voterId:spotId" -> yes | no
  finished JSONB NOT NULL DEFAULT '{}'::jsonb, -- voterId -> 1
  avatars JSONB NOT NULL DEFAULT '{}'::jsonb,  -- public id -> photo
  locked_until TIMESTAMPTZ,                    -- set while a search is running
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS rooms_expires_idx ON rooms(expires_at);
