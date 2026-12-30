# Fed Up

> Where should we eat? Settled.

A web app that solves the group restaurant decision problem two ways:

- **Solo mode** — Tell it what you're craving, what you're not, your price ceiling and distance. Get six real curated picks. No infinite scroll.
- **Group mode** — Host sets location, price and distance and gets a 4-letter code. Everyone joins on their own phone, says what they're in the mood for, and the search is built from everyone's cravings and dietary needs. Then they all swipe through the candidates. First mutual yes wins. The match screen pops on every phone at once.

## How it works

```
[Your inputs] → [Google Places search]
                      ↓
              [Filter + rank by quality]
                      ↓
            [Claude writes why each one fits]
                      ↓
              [Tappable result cards]
```

For group mode, room state lives in Postgres (the `rooms` table) and expires an hour after the last activity. Pusher sends live updates, and phones without it poll every 2 seconds. When every participant has voted yes on the same spot (and nobody voted no), it's declared the match.

## Deploy in 5 minutes

### 1. Get API keys

- **Anthropic API key** — [console.anthropic.com](https://console.anthropic.com) → API Keys → Create. Writes the "Why it fits" line on Pick for me results. Without it, cards show plain facts.
- **Google Places API key** — [console.cloud.google.com](https://console.cloud.google.com) → enable the **Places API (New)** and **Geocoding API** → Credentials → Create API key. Restrict to those two APIs.
- **Pusher app** (for real-time group mode) — [pusher.com](https://pusher.com) → sign up (free) → Channels → Create app → grab the **app ID, key, secret, and cluster** from "App Keys". Free tier covers 200k messages/day and 100 concurrent connections, way more than you need.

### 2. Deploy to Vercel

```bash
git clone <this-repo> forknife
cd forknife
npx vercel
```

Or use the Vercel dashboard: New Project → Import this repo → Deploy.

### 3. Add the Postgres database (accounts and group rooms)

In your Vercel dashboard for the project:

1. Go to **Storage** → **Create Database** → **Neon (Postgres)**. Vercel adds `POSTGRES_URL` for you.
2. Create the tables: paste `db/schema.sql` into the Neon SQL Editor, or run `node scripts/migrate.mjs` with `POSTGRES_URL` set.
3. Redeploy

Already have the database? Run any new files in `db/migrations/` the same way, in order, **before** deploying the code that uses them.

### 4. Set the API key env vars

In Vercel dashboard → Project → Settings → Environment Variables, add:

- `ANTHROPIC_API_KEY`
- `GOOGLE_PLACES_API_KEY`
- `PUSHER_APP_ID`
- `PUSHER_KEY`
- `PUSHER_SECRET`
- `PUSHER_CLUSTER` (e.g. `us2` — whatever you chose in Pusher)

Redeploy. Done.

> **Note**: If you skip the Pusher setup, group mode still works — it automatically falls back to 2-second polling.

## Local development

```bash
npm install
cp .env.example .env.local
# Fill in your keys
npx vercel dev
```

Visit `http://localhost:3000`.

## What's not built yet (future work)

- **Group preferences memory** — Persist veto lists per room/user. Right now state lives in localStorage on the host's device only.
- **Auth** — No login. Rooms expire after 1 hour. For a real product, add Clerk or Auth.js and tie rooms to user accounts.
- **Photos** — Google Places returns photo references; we ignore them to keep the layout tight. Easy to wire in.
- **Tiebreakers** — If two spots tie, the app picks the first. A real product would do a runoff swipe round.
- **Push notifications** — Group members get notified when the room reaches a match. Needs a service worker + Web Push.

## File map

```
fedup/
├── public/
│   ├── index.html      # All screens, single-page
│   ├── styles.css      # Fed Up design system (Mandarin/Electricity/Espresso)
│   ├── app.js          # State, screens, swipe gestures, Pusher subscription
│   └── assets/         # Spaghetti art (the "d" in the logo) + original logo exports
├── api/
│   ├── restaurants.js  # POST: Places search + Claude curation
│   ├── room.js         # POST: create room
│   ├── room/
│   │   └── [code].js   # GET/POST: room state, votes, join
│   ├── pusher-auth.js  # Presence channel authorization
│   ├── config.js       # Returns public Pusher key/cluster to frontend
│   ├── _db.js          # Postgres client + group room storage
│   └── _pusher.js      # Shared server-side Pusher helper
├── db/
│   ├── schema.sql      # All tables
│   └── migrations/     # Changes for an existing database
├── vercel.json
├── package.json
└── .env.example
```

## Design notes

The aesthetic is intentionally not "another food app." Most are clinical-bright with stock food photography. Fed Up is a hand-drawn, sticker-book look — `#fffbf2` cream background, bold navy (`#264653`) strokes on every card and button, red/orange/teal accent blocks, and a rounded Fredoka/Nunito type pairing. Dark mode inverts the cream/navy relationship rather than trying to fake a "dark cream."

The point: the app should feel like a confident waiter handing you a short menu, not a search engine.

Login and onboarding are cosmetic — there's no account backend (see "What's not built yet" above), so they capture a local display name and nothing more. The Friends tab is cosmetic for the same reason: there's no real friend graph, so it's seeded with a few hardcoded demo friends (each with a sample wishlist) to show the intended UI rather than a real social backend.
