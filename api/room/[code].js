import {
  getRoom, getRoomAvatars, addRoomPerson, updateRoomPerson, removeRoomPerson,
  saveRoomVote, undoRoomVote, finishRoomPerson, updateRoom, lockRoom, unlockRoom,
} from '../_db.js';
import { publish } from '../_pusher.js';
import { searchForGroup } from '../restaurants.js';
import { getSessionAvatar } from '../_auth.js';

const MORE_SPOTS = 6;
const DIETARY = ['Gluten-Free', 'Vegetarian'];
const validId = (id) => /^[\w-]{1,40}$/.test(id || '');
const cleanText = (s, max) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, max);

export default async function handler(req, res) {
  try {
    return await handleRoom(req, res);
  } catch (e) {
    console.error('Room error:', e);
    return res.status(e.statusCode || 500).json({ error: 'Something went wrong. Try again.' });
  }
}

async function handleRoom(req, res) {
  const url = new URL(req.url, `https://${req.headers.host}`);
  const parts = url.pathname.split('/').filter(Boolean);
  const code = (parts[2] || '').toUpperCase();
  const action = parts[3];

  if (!code) {
    return res.status(400).json({ error: 'Missing room code' });
  }

  const room = await getRoom(code);
  if (!room) {
    return res.status(404).json({ error: 'Room not found' });
  }

  const addPerson = async (voterId, name) => {
    if (room.people[voterId]) return false;
    const pid = Math.random().toString(36).slice(2, 10);
    const avatar = await getSessionAvatar(req);
    return addRoomPerson(
      code, voterId,
      { pid, name: cleanText(name, 40) || 'Guest', joinedAt: Date.now(), ready: false },
      avatar ? { [pid]: avatar } : {},
    );
  };
  const channel = `presence-room-${room.code}`;
  const started = Array.isArray(room.candidates);
  const body = req.method === 'POST' ? (typeof req.body === 'string' ? JSON.parse(req.body) : req.body) || {} : {};

  // One change to the room at a time, always from its latest state, so a double
  // tap can't run (and pay for) a search twice.
  const withRoomLock = async (change) => {
    const fresh = await lockRoom(code);
    if (!fresh) return res.status(202).json({ ok: true, searching: true });
    try {
      return await change(fresh);
    } catch (e) {
      console.error('Room update error:', e);
      await publish(channel, 'search-failed', {});
      if (e.searchDown) return res.status(503).json({ error: e.message });
      return res.status(500).json({ error: 'Something went wrong. Try again.' });
    } finally {
      await unlockRoom(code);
    }
  };

  // POST /api/room/{code}/join — enter the lobby (safe to repeat)
  if (req.method === 'POST' && action === 'join') {
    if (!validId(body.voterId)) return res.status(400).json({ error: 'Missing voterId' });
    const added = await addPerson(body.voterId, body.name);
    if (added) await publish(channel, started ? 'participants' : 'lobby-updated', {});
    return res.status(200).json(roomState(await getRoom(code), body.voterId));
  }

  // POST /api/room/{code}/answer — save one person's cravings and dietary needs
  if (req.method === 'POST' && action === 'answer') {
    if (!validId(body.voterId)) return res.status(400).json({ error: 'Missing voterId' });
    if (!started) {
      await addPerson(body.voterId, body.name);
      await updateRoomPerson(code, body.voterId, {
        ready: true,
        cravings: (Array.isArray(body.cravings) ? body.cravings : []).slice(0, 8).map(c => cleanText(c, 30)).filter(Boolean),
        text: cleanText(body.text, 60),
        dietary: DIETARY.filter(d => Array.isArray(body.dietary) && body.dietary.includes(d)),
      });
      await publish(channel, 'lobby-updated', {});
    }
    return res.status(200).json(roomState(await getRoom(code), body.voterId));
  }

  // POST /api/room/{code}/leave — drop out of the lobby
  if (req.method === 'POST' && action === 'leave') {
    if (!started && validId(body.voterId)) {
      await removeRoomPerson(code, body.voterId);
      await publish(channel, 'lobby-updated', {});
    }
    return res.status(200).json({ ok: true });
  }

  // POST /api/room/{code}/start — host only: search from everyone's answers
  if (req.method === 'POST' && action === 'start') {
    if (started) return res.status(200).json({ ok: true });
    if (!body.voterId || body.voterId !== room.hostVoterId) {
      return res.status(403).json({ error: 'Only the host can start' });
    }
    const { people } = room;
    const answers = Object.values(people).filter(p => p.ready);
    if (Object.keys(people).length < 2) return res.status(400).json({ error: 'Wait for at least one friend to join' });
    if (!answers.length) return res.status(400).json({ error: 'Nobody has answered yet' });

    return withRoomLock(async (fresh) => {
      if (Array.isArray(fresh.candidates)) return res.status(200).json({ ok: true });
      await publish(channel, 'searching', {});
      const { restaurants, widenedTo } = await searchForGroup(req, {
        coords: fresh.coords, price: fresh.price, distance: fresh.distance, answers,
      });
      if (!restaurants.length) {
        await publish(channel, 'search-failed', {});
        return res.status(422).json({ error: 'Nothing matched nearby. Try different cravings, or a new room with a bigger distance.' });
      }
      // Started without them: drop people who never answered, so the room
      // doesn't wait on them to finish. Opening the stack adds them back.
      const missing = Object.keys(people).filter(id => !people[id].ready);
      await updateRoom(code, { candidates: restaurants, widenedTo, round: 1 }, { dropPeople: missing });
      await publish(channel, 'started', {});
      return res.status(200).json({ ok: true });
    });
  }

  // After a round with no match, anyone in the room can settle it for everyone.
  // POST /api/room/{code}/choose — go with a spot anyway
  // POST /api/room/{code}/more — add another round of spots
  if (req.method === 'POST' && (action === 'choose' || action === 'more')) {
    return withRoomLock(async (fresh) => {
      const { people, finished } = fresh;
      const votes = tallyVotes(fresh);
      if (!people[body.voterId]) return res.status(403).json({ error: 'Join the room first' });
      // Someone else got there first: their phone just needs to catch up
      if (fresh.chosen || body.round !== fresh.round) return res.status(200).json({ ok: true, stale: true });
      if (!allFinished(people, finished)) return res.status(409).json({ error: 'Someone is still swiping' });

      if (action === 'choose') {
        if (!fresh.candidates.some(c => (c.id || c.name) === body.spotId)) return res.status(400).json({ error: 'Unknown spot' });
        const chosen = { spotId: body.spotId, yes: votes[body.spotId]?.yes.length || 0, total: Object.keys(people).length };
        await updateRoom(code, { chosen });
        await publish(channel, 'chosen', {});
        return res.status(200).json({ ok: true });
      }

      await publish(channel, 'searching', {});
      const { restaurants, widenedTo } = await searchForGroup(req, {
        coords: fresh.coords, price: fresh.price, distance: fresh.distance,
        answers: Object.values(people).filter(p => p.ready),
        count: MORE_SPOTS, minimum: MORE_SPOTS, excludeIds: fresh.candidates.map(c => c.id),
      });
      if (!restaurants.length) {
        await publish(channel, 'search-failed', {});
        return res.status(422).json({ error: "That's every spot we could find nearby." });
      }
      await updateRoom(code, {
        candidates: [...fresh.candidates, ...restaurants], widenedTo, round: fresh.round + 1,
      }, { newRound: true });
      await publish(channel, 'more-spots', {});
      return res.status(200).json({ ok: true });
    });
  }

  // POST /api/room/{code}/finish-without — stop waiting for whoever is still swiping.
  // They stay in the room and their votes count; the round just ends without them.
  if (req.method === 'POST' && action === 'finish-without') {
    return withRoomLock(async (fresh) => {
      const { people, finished } = fresh;
      if (!people[body.voterId] || !finished[body.voterId]) return res.status(403).json({ error: 'Finish swiping first' });
      if (body.round !== fresh.round) return res.status(200).json({ ok: true, stale: true });
      const missing = Object.keys(people).filter(id => !finished[id] && !people[id].skipped);
      for (const id of missing) await updateRoomPerson(code, id, { skipped: fresh.round });
      const end = roundResult(await getRoom(code));
      if (end.everyoneDone) await publish(channel, 'session-ended', { matches: end.finalMatches, closest: end.closest });
      return res.status(200).json({ ok: true });
    });
  }

  // GET /api/room/{code} — the candidate stack
  if (req.method === 'GET' && !action) {
    return res.status(200).json({
      candidates: room.candidates || [],
      widenedTo: room.widenedTo || null,
      round: room.round || 1,
      code: room.code,
      location: room.location,
    });
  }

  // GET /api/room/{code}/state — who's here, who's done, and current matches
  if (req.method === 'GET' && action === 'state') {
    const current = roomState(room, url.searchParams.get('voterId'));
    const votes = tallyVotes(room);
    const matches = computeMatches(votes);
    return res.status(200).json({
      ...current,
      matches,
      closest: current.everyoneDone && !matches.length ? closestSpot(room, votes, current.people.length) : null,
      round: room.round || 1,
      chosen: room.chosen || null,
    });
  }

  // GET /api/room/{code}/avatars — photos by public id. Kept apart from /state
  // because they're large and /state is polled.
  if (req.method === 'GET' && action === 'avatars') {
    return res.status(200).json({ avatars: await getRoomAvatars(code) });
  }

  // POST /api/room/{code}/vote — record a vote
  // POST /api/room/{code}/undo — take back a vote
  if (req.method === 'POST' && (action === 'vote' || action === 'undo')) {
    const { spotId, vote, voterId } = body;
    if (!validId(voterId) || !spotId || (action === 'vote' && !['yes', 'no'].includes(vote))) {
      return res.status(400).json({ error: 'Invalid vote' });
    }
    if (!started || !room.candidates.some(c => (c.id || c.name) === spotId)) {
      return res.status(400).json({ error: 'Unknown spot' });
    }
    if (await addPerson(voterId, body.name)) await publish(channel, 'participants', {});
    // Skipped in an earlier round but back now, so the room waits for them again
    const { skipped } = room.people[voterId] || {};
    if (skipped && skipped < room.round) await updateRoomPerson(code, voterId, { skipped: null });

    const before = computeMatches(tallyVotes(room));
    const after = action === 'vote'
      ? await saveRoomVote(code, voterId, spotId, vote)
      : await undoRoomVote(code, voterId, spotId);
    if (action === 'undo' && room.finished[voterId]) await publish(channel, 'voter-finished', {});
    const votes = tallyVotes(after);
    const matches = computeMatches(votes);
    const firstNew = matches.find(m => !before.includes(m)) || null;

    // Push real-time updates to everyone in the room
    await publish(channel, 'vote', {
      spotId,
      vote: action === 'vote' ? vote : null,
      voterId,
      tally: { yes: votes[spotId]?.yes.length || 0, no: votes[spotId]?.no.length || 0 },
      allMatches: matches,
    });
    if (firstNew) await publish(channel, 'match', { spotId: firstNew, allMatches: matches });

    return res.status(200).json({ ok: true, matched: !!firstNew, matchSpot: firstNew, totalMatches: matches.length });
  }

  // POST /api/room/{code}/finish — mark a voter as having finished their stack
  if (req.method === 'POST' && action === 'finish') {
    if (!started || !validId(body.voterId)) return res.status(400).json({ error: 'Invalid request' });
    await addPerson(body.voterId, body.name);
    const { everyoneDone, finalMatches, closest } = roundResult(await finishRoomPerson(code, body.voterId));

    await publish(channel, 'voter-finished', {});
    // If everyone is done swiping, fire the session-ended event
    if (everyoneDone) await publish(channel, 'session-ended', { matches: finalMatches, closest });

    return res.status(200).json({ ok: true, everyoneDone, finalMatches, closest });
  }

  return res.status(404).json({ error: 'Not found' });
}

// What everyone in the room may see. Other people's voter ids and answers stay
// on the server; pid is a random public id used to look up photos.
function roomState(room, voterId) {
  const { people, finished } = room;
  return {
    started: Array.isArray(room.candidates),
    everyoneDone: allFinished(people, finished),
    isHost: !!voterId && voterId === room.hostVoterId,
    people: Object.entries(people)
      .sort(([, a], [, b]) => a.joinedAt - b.joinedAt)
      .map(([id, p]) => ({
        pid: p.pid, name: p.name, ready: !!p.ready, finished: !!finished[id], skipped: !!p.skipped,
        isHost: id === room.hostVoterId, isYou: id === voterId,
      })),
  };
}

// The spot most people liked when nothing was unanimous. Ties go to the one with
// fewer passes, then to the better-ranked spot.
function closestSpot(room, votes, total) {
  const best = room.candidates
    .map(c => ({ spotId: c.id || c.name, yes: votes[c.id || c.name]?.yes.length || 0, no: votes[c.id || c.name]?.no.length || 0 }))
    .sort((a, b) => b.yes - a.yes || a.no - b.no)[0];
  return best?.yes ? { spotId: best.spotId, yes: best.yes, total } : null;
}

function roundResult(room) {
  const votes = tallyVotes(room);
  const everyoneDone = allFinished(room.people, room.finished);
  const finalMatches = computeMatches(votes);
  const closest = everyoneDone && !finalMatches.length ? closestSpot(room, votes, Object.keys(room.people).length) : null;
  return { everyoneDone, finalMatches, closest };
}

function allFinished(people, finished) {
  const ids = Object.keys(people);
  return ids.length >= 2 && ids.every(id => finished[id] || people[id].skipped);
}

// Vote keys are "voterId:spotId" -> yes | no. Voter ids never contain a colon.
function tallyVotes(room) {
  const votes = {};
  for (const [field, vote] of Object.entries(room.votes)) {
    const i = field.indexOf(':');
    const spotId = field.slice(i + 1);
    votes[spotId] ||= { yes: [], no: [] };
    votes[spotId][vote]?.push(field.slice(0, i));
  }
  return votes;
}

// A match is a place where at least 2 unique people said yes AND nobody said no.
// This is more robust than requiring ALL participants to vote (since people leave tabs open, drop off, etc).
function computeMatches(votes) {
  return Object.keys(votes).filter(id => votes[id].yes.length >= 2 && votes[id].no.length === 0);
}
