import { kv } from '../_kv.js';
import { publish } from '../_pusher.js';
import { searchForGroup } from '../restaurants.js';

const ROOM_TTL = 3600;
const DIETARY = ['Gluten-Free', 'Vegetarian'];
const validId = (id) => /^[\w-]{1,40}$/.test(id || '');
const cleanText = (s, max) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, max);

export default async function handler(req, res) {
  const url = new URL(req.url, `https://${req.headers.host}`);
  const parts = url.pathname.split('/').filter(Boolean);
  const code = parts[2];
  const action = parts[3];

  if (!code) {
    return res.status(400).json({ error: 'Missing room code' });
  }

  const key = `room:${code.toUpperCase()}`;
  const room = await kv.get(key);
  if (!room) {
    return res.status(404).json({ error: 'Room not found' });
  }

  // Each person's name and answers live in their own hash field, so two people
  // answering at the same moment can't overwrite each other.
  const peopleKey = `${key}:people`;
  const channel = `presence-room-${room.code}`;
  const started = Array.isArray(room.candidates);
  const body = req.method === 'POST' ? (typeof req.body === 'string' ? JSON.parse(req.body) : req.body) || {} : {};

  // POST /api/room/{code}/join — enter the lobby (safe to repeat)
  if (req.method === 'POST' && action === 'join') {
    if (!validId(body.voterId)) return res.status(400).json({ error: 'Missing voterId' });
    if (!started) {
      const added = await kv.hsetnx(peopleKey, body.voterId, {
        name: cleanText(body.name, 40) || 'Guest', joinedAt: Date.now(), ready: false,
      });
      await kv.expire(peopleKey, ROOM_TTL);
      if (added) await publish(channel, 'lobby-updated', {});
    }
    return res.status(200).json(await lobbyState(room, peopleKey, body.voterId));
  }

  // POST /api/room/{code}/answer — save one person's cravings and dietary needs
  if (req.method === 'POST' && action === 'answer') {
    if (!validId(body.voterId)) return res.status(400).json({ error: 'Missing voterId' });
    if (!started) {
      const existing = await kv.hget(peopleKey, body.voterId);
      await kv.hset(peopleKey, {
        [body.voterId]: {
          name: existing?.name || cleanText(body.name, 40) || 'Guest',
          joinedAt: existing?.joinedAt || Date.now(),
          ready: true,
          cravings: (Array.isArray(body.cravings) ? body.cravings : []).slice(0, 8).map(c => cleanText(c, 30)).filter(Boolean),
          text: cleanText(body.text, 60),
          dietary: DIETARY.filter(d => Array.isArray(body.dietary) && body.dietary.includes(d)),
        },
      });
      await Promise.all([kv.expire(peopleKey, ROOM_TTL), kv.expire(key, ROOM_TTL)]);
      await publish(channel, 'lobby-updated', {});
    }
    return res.status(200).json(await lobbyState(room, peopleKey, body.voterId));
  }

  // POST /api/room/{code}/leave — drop out of the lobby
  if (req.method === 'POST' && action === 'leave') {
    if (!started && validId(body.voterId)) {
      await kv.hdel(peopleKey, body.voterId);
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
    const people = (await kv.hgetall(peopleKey)) || {};
    const answers = Object.values(people).filter(p => p.ready);
    if (!answers.length) return res.status(400).json({ error: 'Nobody has answered yet' });

    // A double tap must not run (and pay for) the search twice
    const lockKey = `${key}:starting`;
    if (!(await kv.set(lockKey, 1, { nx: true, ex: 60 }))) return res.status(202).json({ ok: true, searching: true });
    try {
      await publish(channel, 'searching', {});
      const { restaurants, widenedTo } = await searchForGroup(req, {
        coords: room.coords, price: room.price, distance: room.distance, answers,
      });
      if (!restaurants.length) {
        await publish(channel, 'search-failed', {});
        return res.status(422).json({ error: 'Nothing matched nearby. Try different cravings, or a new room with a bigger distance.' });
      }
      room.candidates = restaurants;
      room.widenedTo = widenedTo;
      room.voters = Object.keys(people);
      room.participants = room.voters.length;
      await kv.set(key, room, { ex: ROOM_TTL });
      await publish(channel, 'started', {});
      return res.status(200).json({ ok: true });
    } catch (e) {
      console.error('Room start error:', e);
      await publish(channel, 'search-failed', {});
      return res.status(500).json({ error: 'Search failed. Try again.' });
    } finally {
      await kv.del(lockKey);
    }
  }

  // GET /api/room/{code} — fetch room data; increment participant count if voterId is new
  if (req.method === 'GET' && !action) {
    const voterId = url.searchParams.get('voterId');
    if (!room.voters) room.voters = [];
    if (started && voterId && !room.voters.includes(voterId)) {
      room.voters.push(voterId);
      room.participants = room.voters.length;
      await kv.set(key, room, { ex: 3600 });
      // Notify other clients that someone joined
      await publish(`presence-room-${room.code}`, 'participants', {
        participants: room.participants,
      });
    }
    return res.status(200).json({
      candidates: room.candidates || [],
      widenedTo: room.widenedTo || null,
      code: room.code,
      location: room.location,
      participants: room.participants || 1,
    });
  }

  // GET /api/room/{code}/state — current state snapshot (used by polling fallback)
  if (req.method === 'GET' && action === 'state') {
    const matches = computeMatches(room);
    const lobby = started ? { started } : await lobbyState(room, peopleKey, url.searchParams.get('voterId'));
    return res.status(200).json({
      ...lobby,
      participants: started ? room.participants || 1 : lobby.people.length,
      matches,
      totalSwiped: Object.keys(room.votes || {}).length,
    });
  }

  // POST /api/room/{code}/vote — record a vote
  if (req.method === 'POST' && action === 'vote') {
    const { spotId, vote, voterId } = body;

    if (!room.votes) room.votes = {};
    if (!room.votes[spotId]) room.votes[spotId] = { yes: [], no: [] };
    if (!Array.isArray(room.votes[spotId].yes)) room.votes[spotId].yes = [];
    if (!Array.isArray(room.votes[spotId].no)) room.votes[spotId].no = [];

    // Make sure this voter is registered as a participant
    if (!room.voters) room.voters = [];
    if (voterId && !room.voters.includes(voterId)) {
      room.voters.push(voterId);
      room.participants = room.voters.length;
    }

    // De-dup: if voter already voted on this spot, remove old vote first
    const oppositeVote = vote === 'yes' ? 'no' : 'yes';
    room.votes[spotId][oppositeVote] = room.votes[spotId][oppositeVote].filter(v => v !== voterId);
    const list = room.votes[spotId][vote];
    if (voterId && !list.includes(voterId)) list.push(voterId);

    const prevMatches = new Set(computeMatches(room));
    await kv.set(key, room, { ex: 3600 });
    const newMatchList = computeMatches(room);
    const firstNew = newMatchList.find(m => !prevMatches.has(m));

    // Push real-time updates to everyone in the room
    await publish(`presence-room-${room.code}`, 'vote', {
      spotId,
      vote,
      voterId,
      tally: {
        yes: room.votes[spotId].yes.length,
        no: room.votes[spotId].no.length,
      },
      totalMatches: newMatchList.length,
      participants: room.participants,
    });

    if (firstNew) {
      await publish(`presence-room-${room.code}`, 'match', {
        spotId: firstNew,
        allMatches: newMatchList,
      });
    }

    return res.status(200).json({
      ok: true,
      matched: !!firstNew,
      matchSpot: firstNew || null,
      totalMatches: newMatchList.length,
      participants: room.participants,
    });
  }

  // POST /api/room/{code}/finish — mark a voter as having finished their stack
  if (req.method === 'POST' && action === 'finish') {
    const { voterId } = body;

    if (!room.voters) room.voters = [];
    if (!room.finishedVoters) room.finishedVoters = [];
    if (voterId && !room.voters.includes(voterId)) {
      room.voters.push(voterId);
      room.participants = room.voters.length;
    }
    if (voterId && !room.finishedVoters.includes(voterId)) {
      room.finishedVoters.push(voterId);
    }

    await kv.set(key, room, { ex: 3600 });

    const everyoneDone = room.finishedVoters.length >= room.voters.length && room.voters.length >= 2;
    const finalMatches = computeMatches(room);

    // Notify the room that this voter finished
    await publish(`presence-room-${room.code}`, 'voter-finished', {
      voterId,
      finishedCount: room.finishedVoters.length,
      totalCount: room.voters.length,
    });

    // If everyone is done swiping, fire the session-ended event
    if (everyoneDone) {
      await publish(`presence-room-${room.code}`, 'session-ended', {
        matches: finalMatches,
      });
    }

    return res.status(200).json({
      ok: true,
      everyoneDone,
      finalMatches,
      finishedCount: room.finishedVoters.length,
      totalCount: room.voters.length,
    });
  }

  return res.status(404).json({ error: 'Not found' });
}

// What the lobby shows. Other people's voter ids and answers stay on the server.
async function lobbyState(room, peopleKey, voterId) {
  const people = Object.entries((await kv.hgetall(peopleKey)) || {})
    .sort(([, a], [, b]) => a.joinedAt - b.joinedAt)
    .map(([id, p]) => ({ name: p.name, ready: !!p.ready, isHost: id === room.hostVoterId, isYou: id === voterId }));
  return { started: Array.isArray(room.candidates), isHost: !!voterId && voterId === room.hostVoterId, people };
}

function computeMatches(room) {
  const matches = [];
  const votes = room.votes || {};
  // A match is a place where at least 2 unique people said yes AND nobody said no.
  // This is more robust than requiring ALL participants to vote (since people leave tabs open, drop off, etc).
  for (const [spotId, tally] of Object.entries(votes)) {
    const yesVoters = Array.isArray(tally.yes) ? tally.yes : [];
    const noVoters = Array.isArray(tally.no) ? tally.no : [];
    if (yesVoters.length >= 2 && noVoters.length === 0) {
      matches.push(spotId);
    }
  }
  return matches;
}
