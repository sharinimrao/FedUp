import { sql } from '@vercel/postgres';

// @vercel/postgres reads POSTGRES_URL (etc.) lazily per-query, so there's
// nothing to eagerly instantiate here — just re-export the tagged template
// with a clearer error if the Postgres integration isn't connected yet.
export { sql };

export function requireDb() {
  if (!process.env.POSTGRES_URL) {
    const err = new Error('Postgres is not connected yet — connect the Postgres/Neon integration in the Vercel dashboard.');
    err.statusCode = 503;
    throw err;
  }
}

/* ---------- Group rooms ----------
   One row per room. Each change below is a single UPDATE that merges into the
   latest row, so people acting at the same moment can't overwrite each other. */

// Rooms last an hour after the last activity. Returns false if the code is taken.
export async function createRoom(code, data, people, avatars) {
  requireDb();
  await sql`DELETE FROM rooms WHERE expires_at < now()`;
  const { rows } = await sql`
    INSERT INTO rooms (code, data, people, avatars, expires_at)
    VALUES (${code}, ${JSON.stringify(data)}::jsonb, ${JSON.stringify(people)}::jsonb, ${JSON.stringify(avatars)}::jsonb, now() + interval '1 hour')
    ON CONFLICT (code) DO NOTHING
    RETURNING code
  `;
  return rows.length > 0;
}

// Photos are left out: they're large, and rooms are read every 2 seconds.
const toRoom = (row) => row && { ...row.data, people: row.people, votes: row.votes, finished: row.finished };

export async function getRoom(code) {
  requireDb();
  const { rows } = await sql`
    SELECT data, people, votes, finished FROM rooms WHERE code = ${code} AND expires_at > now()
  `;
  return toRoom(rows[0]) || null;
}

export async function getRoomAvatars(code) {
  const { rows } = await sql`SELECT avatars FROM rooms WHERE code = ${code}`;
  return rows[0]?.avatars || {};
}

// Returns false if they were already in the room.
export async function addRoomPerson(code, voterId, person, avatars) {
  const { rows } = await sql`
    UPDATE rooms SET
      people = people || jsonb_build_object(${voterId}::text, ${JSON.stringify(person)}::jsonb),
      avatars = avatars || ${JSON.stringify(avatars)}::jsonb,
      expires_at = now() + interval '1 hour'
    WHERE code = ${code} AND NOT jsonb_exists(people, ${voterId}::text)
    RETURNING code
  `;
  return rows.length > 0;
}

// Merges into what's already saved about one person.
export async function updateRoomPerson(code, voterId, changes) {
  await sql`
    UPDATE rooms SET
      people = jsonb_set(people, ARRAY[${voterId}::text], (people -> ${voterId}::text) || ${JSON.stringify(changes)}::jsonb),
      expires_at = now() + interval '1 hour'
    WHERE code = ${code} AND jsonb_exists(people, ${voterId}::text)
  `;
}

export async function removeRoomPerson(code, voterId) {
  await sql`UPDATE rooms SET people = people - ${voterId}::text WHERE code = ${code}`;
}

// The three below return the room as it stands right after the change.
export async function saveRoomVote(code, voterId, spotId, vote) {
  const { rows } = await sql`
    UPDATE rooms SET
      votes = votes || jsonb_build_object(${`${voterId}:${spotId}`}::text, ${vote}::text),
      expires_at = now() + interval '1 hour'
    WHERE code = ${code}
    RETURNING data, people, votes, finished
  `;
  return toRoom(rows[0]);
}

// They have a card left again, so they're no longer finished either.
export async function undoRoomVote(code, voterId, spotId) {
  const { rows } = await sql`
    UPDATE rooms SET
      votes = votes - ${`${voterId}:${spotId}`}::text,
      finished = finished - ${voterId}::text,
      expires_at = now() + interval '1 hour'
    WHERE code = ${code}
    RETURNING data, people, votes, finished
  `;
  return toRoom(rows[0]);
}

export async function finishRoomPerson(code, voterId) {
  const { rows } = await sql`
    UPDATE rooms SET
      finished = finished || jsonb_build_object(${voterId}::text, 1),
      expires_at = now() + interval '1 hour'
    WHERE code = ${code}
    RETURNING data, people, votes, finished
  `;
  return toRoom(rows[0]);
}

// Saves new spots, a new round or the final choice. dropPeople removes people by
// voter id, and newRound clears who has finished.
export async function updateRoom(code, changes, { dropPeople = [], newRound = false } = {}) {
  await sql`
    UPDATE rooms SET
      data = data || ${JSON.stringify(changes)}::jsonb,
      people = people - ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(dropPeople)}::jsonb)),
      finished = CASE WHEN ${newRound}::boolean THEN '{}'::jsonb ELSE finished END,
      expires_at = now() + interval '1 hour'
    WHERE code = ${code}
  `;
}

// Only one caller gets the lock. It lapses after a minute in case that request dies.
// Returns the latest room, or null if someone else holds the lock.
export async function lockRoom(code) {
  const { rows } = await sql`
    UPDATE rooms SET locked_until = now() + interval '1 minute'
    WHERE code = ${code} AND (locked_until IS NULL OR locked_until < now())
    RETURNING data, people, votes, finished
  `;
  return toRoom(rows[0]) || null;
}

export async function unlockRoom(code) {
  await sql`UPDATE rooms SET locked_until = NULL WHERE code = ${code}`;
}
