# MailFlow — Deployment Guide

**Stack:** Frontend on **Vercel** · Backend on **Render (free)** · Database on **Neon Postgres (free)**.
Backend may sleep after ~15 min idle (first request then takes ~1 min to wake), but **data lives in Neon, so nothing is lost**.

---

## What Phase-1 did

- Migrated the database from SQLite → **PostgreSQL** (works with Neon).
- All queries ported and **tested against a real Postgres** (schema, CRUD, transactions, scheduler, analytics).
- Backend made deploy-ready: central config, env-driven CORS, error handling, graceful shutdown, health check.
- Frontend API base is now configurable (`VITE_API_URL`) so it can live on a different domain.

No feature logic changed. SMTP/IMAP/Groq credentials are still entered in the app's **Settings** page after deploy.

---

## Step 1 — Database (Neon)
1. Create a free project at neon.tech.
2. Copy the **pooled** connection string (looks like `postgres://user:pass@ep-xxx-pooler.region.aws.neon.tech/neondb?sslmode=require`).
3. That's it — the app creates its tables automatically on first boot.

## Step 2 — Backend (Render)
**Blueprint (uses `render.yaml`):**
1. Push the repo to GitHub.
2. Render → **New → Blueprint** → select the repo.
3. Set env vars when prompted:
   - `DATABASE_URL` = your Neon pooled string
   - `GROQ_KEYS` = your Groq keys (comma-separated) — optional, can set later in Settings
   - `CORS_ORIGINS` = your Vercel URL (you'll get it in Step 3; you can set it after)
4. Deploy. Note the backend URL, e.g. `https://mailflow-api.onrender.com`.

**Manual (if not using the blueprint):** New → Web Service → Root Directory `backend`, Build `npm install`, Start `npm start`, Health check `/api/health`, same env vars.

## Step 3 — Frontend (Vercel)
1. Vercel → **New Project** → import the repo.
2. **Root Directory:** `frontend`. Framework autodetects as Vite.
3. Add an environment variable:
   - `VITE_API_URL` = `https://<your-render-backend>/api`  (note the `/api` suffix)
4. Deploy. Copy the Vercel URL, then go back to Render and set `CORS_ORIGINS` to that URL; redeploy the backend.

## Step 4 — Configure & test
1. Open the Vercel URL, log in (`APP_PASSCODE`, default `admin`).
2. **Settings** → enter Gmail SMTP + IMAP + Groq key.
3. Send a test email to yourself → reply → confirm it's detected and classified.

---

## Environment variables (backend)
See `backend/.env.example`. Key ones:

| Var | Purpose |
|---|---|
| `DATABASE_URL` | Neon Postgres connection string (**required**) |
| `CORS_ORIGINS` | your Vercel URL (required for the split deploy) |
| `GROQ_KEYS` | Groq keys, comma-separated (optional; or set in Settings) |
| `APP_PASSCODE` | login passcode |
| `DB_TIMEZONE` | timezone for scheduled-send logic (default `Asia/Kolkata`) |
| `ENABLE_SCHEDULER` / `ENABLE_REPLY_POLLER` | background jobs on/off |

Frontend needs one: `VITE_API_URL` = `https://<render-backend>/api`.

---

## Local development
1. `backend/.env`: set `DATABASE_URL` to a local Postgres (or your Neon string).
2. `cd backend && npm install && npm start`
3. `cd frontend && npm install && npm run dev` (Vite proxies `/api` to `localhost:5000`).

## Moving existing local SQLite data to Neon (optional)
Your old local data lived in SQLite. If you need to carry it over, the simplest path is a one-off export/import per table (templates, companies, history). Tell me and I'll generate a migration script — otherwise the app starts clean with the seeded templates.

## Single-service alternative
If you'd rather not use Vercel, the backend can also serve the frontend itself:
build the frontend (`npm run build` in `frontend`) and deploy one Render service with
`DATABASE_URL` set; leave `CORS_ORIGINS` empty and don't set `VITE_API_URL`. Simpler, one URL, still uses Neon.
