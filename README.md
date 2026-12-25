# Krikbuzz Live — Full Stack Cricket Match Centre

A runnable full-stack demo built with React + Vite, Express, Socket.IO and JSON-file persistence. The demo match (`demo`) generates a delivery every 2 seconds.

## Requirements
- Node.js 18+ (Node 26 is fine)
- Two terminal windows

## 1. Start backend
```bash
cd backend
npm install
# Optional: copy .env.example to .env and set a long JWT_SECRET / Gemini API key
npm run dev
```
Backend: http://localhost:4000  
Health check: http://localhost:4000/api/health

Default demo admin:
- Email: `admin@krikbuzz.com`
- Password: `Admin@123`

Change these credentials and JWT_SECRET before any public deployment. Admin is seeded on first start.

## 2. Start frontend
Open a second terminal:
```bash
cd frontend
npm install
npm run dev
```
Open http://localhost:5173

Create a fan account from the signup screen, or sign in with the demo admin credentials.

## API contract
- `GET /api/health`
- `POST /api/auth/signup` `{email,password,name}`
- `POST /api/auth/login` `{email,password}`
- `GET /api/matches`
- `GET /api/matches/:id/balls?since=<seq>`
- Socket.IO at `/ws?matchId=demo&since=<seq>` (Socket.IO transport; emits `message` with `type: ball`)
- `POST /api/matches/:id/predictions` `{innings,over,bucket}`
- `GET /api/matches/:id/leaderboard`
- `POST /api/matches/:id/chat` `{text}`
- `POST /api/matches/:id/ask` `{question}`
- `POST /api/matches/:id/simulate` (admin only)

## Notes / demo scope
- Ball events are stored in `backend/data.json`; this is persistent local demo storage, not a production database.
- Ball simulator is automatic (2-second interval); admin can also manually generate a ball.
- The frontend reconnects through Socket.IO and requests the ball history from sequence 0 at startup; the server supports `since` replay on the socket handshake.
- AI commentary uses Gemini if `GEMINI_API_KEY` is configured; otherwise a deterministic data-only fallback line is used. The feed event is emitted before commentary generation.
- Ask the match answers a small set of statistics directly from stored ball data and refuses unsupported questions.
- Chat includes basic keyword moderation and a 5-message/10-second per-user rate limit. This is a lightweight demo guardrail, not a production AI moderation service.
- JSON file persistence is suitable for a local submission demo only. For production / 100k fans, use PostgreSQL or MongoDB, Redis pub/sub, horizontal Socket.IO scaling, a durable event log, and a real moderation/LLM pipeline.
- Prediction endpoint locks after the over has started and enforces one prediction per user per over. Scoring is applied after six legal deliveries.
