-- Fed Up: user persistence schema (Postgres / Neon)
-- Run via scripts/migrate.mjs. Idempotent — safe to run more than once.

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  auth_provider TEXT NOT NULL DEFAULT 'local', -- 'local' | 'google'
  google_id TEXT UNIQUE,
  password_hash TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS dietary_preferences (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  preference TEXT NOT NULL,
  PRIMARY KEY (user_id, preference)
);

CREATE TABLE IF NOT EXISTS been_there (
  id SERIAL PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_name TEXT NOT NULL,
  cuisine TEXT,
  price TEXT,
  city TEXT,
  marked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, restaurant_name)
);

CREATE TABLE IF NOT EXISTS wish_list (
  id SERIAL PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_name TEXT NOT NULL,
  cuisine TEXT,
  price TEXT,
  city TEXT,
  added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, restaurant_name)
);

CREATE TABLE IF NOT EXISTS friendships (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  friend_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'accepted', -- 'pending' | 'accepted' | 'blocked'
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, friend_id)
);

-- Group rooms. Each one is a single row, so every vote or answer is one atomic
-- UPDATE. Rooms last an hour after the last activity.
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

ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_url TEXT;

-- Google place id, for photos. NULL = not looked up yet, empty = no match
ALTER TABLE been_there ADD COLUMN IF NOT EXISTS place_id TEXT;
ALTER TABLE wish_list ADD COLUMN IF NOT EXISTS place_id TEXT;

CREATE INDEX IF NOT EXISTS been_there_user_idx ON been_there(user_id);
CREATE INDEX IF NOT EXISTS wish_list_user_idx ON wish_list(user_id);
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id);
CREATE INDEX IF NOT EXISTS sessions_expires_idx ON sessions(expires_at);
CREATE INDEX IF NOT EXISTS friendships_friend_idx ON friendships(friend_id);
CREATE INDEX IF NOT EXISTS rooms_expires_idx ON rooms(expires_at);
