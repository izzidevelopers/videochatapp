# Roomly — real-time video chat rooms

Create a room, share the link, and talk face to face. Live video and audio
stream directly between participants (WebRTC); a small Node server only
handles room creation and signaling.

## Features

- **Instant rooms** — one click creates a room with a short shareable code (e.g. `AB2-XY7-Q9K`)
- **Invite by link** — anyone who opens the link drops straight into the room
- **Live video & audio** — peer-to-peer WebRTC, up to ~12 people per room
- **Mic / camera toggles**, with a real speaking indicator (actual mic-level detection, not a fake animation)
- **Screen sharing** — swap your camera for your screen mid-call
- **In-room chat** — text messages with timestamps, unread badge
- **Reactions** — floating emoji, broadcast to everyone in the room
- **Participants panel** — see who's in the room and who's the host
- No accounts, no database — everything lives in memory for the life of the room

## Project structure

```
videochat-app/
├── server.js          Express + Socket.io signaling server
├── package.json
├── railway.json        Railway deploy config
└── public/
    ├── index.html      Lobby + call screen markup
    ├── style.css        Design system + layout
    └── app.js           WebRTC mesh logic, chat, reactions, UI
```

## Run it locally

Requires Node 18+.

```bash
npm install
npm start
```

Open **http://localhost:3000** in two browser tabs (or two devices on the
same network) to test a call with yourself.

> Camera/microphone access requires either `localhost` or HTTPS — both are
> fine for local dev, but a deployed version must be served over HTTPS,
> which Railway provides automatically.

## Deploy to Railway

**Option A — from GitHub (recommended)**
1. Push this folder to a new GitHub repo.
2. In [Railway](https://railway.com), click **New Project → Deploy from GitHub repo** and select it.
3. Railway detects `package.json`, runs `npm install`, then `npm start` (via `railway.json`).
4. Once deployed, open the generated `*.up.railway.app` URL — that's your app.

**Option B — from the CLI**
```bash
npm install -g @railway/cli
railway login
railway init
railway up
```

No environment variables are required to get started — Railway sets `PORT`
automatically and `server.js` reads it (`process.env.PORT`).

## How it works

- **Signaling only, not media.** The server relays WebRTC offers/answers/ICE
  candidates and lightweight events (chat, reactions, join/leave) over
  Socket.io. Actual video/audio flows directly between browsers.
- **Mesh topology.** Every participant connects directly to every other
  participant. This keeps things simple and fast for small rooms (a
  handful of people); it isn't meant to scale to large webinars, since each
  participant's upload bandwidth is shared across every peer.
- **Rooms live in memory.** If the server restarts, active rooms are lost.
  That's fine for a single Railway instance; if you scale to multiple
  replicas, you'll need sticky sessions or to move room state into
  something shared like Redis, since Socket.io rooms are per-process.

## Notes on reliability

WebRTC needs a path between two computers. STUN (already configured, using
Google's public servers) is enough for most home/office networks. Some
networks (strict corporate firewalls, some mobile carriers) require a TURN
relay to connect at all. To add one, open `public/app.js` and add your TURN
credentials to the `ICE_SERVERS` array near the top of the file:

```js
const ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'turn:your-turn-host:3478', username: '...', credential: '...' },
];
```

Managed TURN options include Twilio's Network Traversal Service, Cloudflare
Calls, or a self-hosted [coturn](https://github.com/coturn/coturn) server.

## Ideas to extend it

- Persist chat history per room (Redis or a database)
- Recording (MediaRecorder on a combined canvas, or an SFU-based approach)
- Waiting room / host approval before joining
- Virtual backgrounds or blur (e.g. via MediaPipe)
- Move to an SFU (e.g. LiveKit, mediasoup) if you need rooms larger than ~12 people
