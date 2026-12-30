import { createRoom } from './_db.js';
import { geocode } from './restaurants.js';
import { getSessionAvatar } from './_auth.js';

function genCode() {
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 4; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return code;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    const { location, hostVoterId, hostName } = body;
    if (!location || !/^[\w-]{1,40}$/.test(hostVoterId || '')) {
      return res.status(400).json({ error: 'Missing location or host' });
    }
    // Resolve the location now, so a typo fails here and not after everyone
    // has joined and answered.
    const geo = await geocode(body.coords || String(location));

    const room = {
      location,
      coords: { lat: geo.lat, lng: geo.lng },
      price: ['$', '$$', '$$$', '$$$$'].includes(body.price) ? body.price : '$$',
      distance: Math.min(25, Math.max(1, Number(body.distance) || 5)),
      hostVoterId,
      candidates: null, // filled in when the host starts, from everyone's answers
      createdAt: Date.now(),
    };

    const pid = Math.random().toString(36).slice(2, 10); // public id, safe to share with the room
    const people = {
      [hostVoterId]: { pid, name: String(hostName || 'Host').slice(0, 40), joinedAt: Date.now(), ready: false },
    };
    const avatar = await getSessionAvatar(req);

    let code;
    for (let attempt = 0; attempt < 5 && !code; attempt++) {
      const candidate = genCode();
      if (await createRoom(candidate, { ...room, code: candidate }, people, avatar ? { [pid]: avatar } : {})) code = candidate;
    }
    if (!code) throw new Error('Could not create a room. Try again.');

    return res.status(200).json({ code });
  } catch (e) {
    console.error('Room create error:', e);
    return res.status(e.statusCode || 500).json({ error: e.message });
  }
}
