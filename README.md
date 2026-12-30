# DEEKSH AI

A local-first personal AI workspace for long-term memory, source-cited document search (Hybrid RAG), and deterministic task & reminder execution. Runs locally by default with optional cloud LLM and email integrations.

<img width="1917" height="968" alt="Screenshot 2026-12-15 230929" src="https://github.com/user-attachments/assets/c2944fcc-e806-4bae-b373-dbec433651bd" />


---

## Core Pillars

### 1. Autonomous Long-Term Memory Vault
Asynchronous background extraction pipeline (`auto-extraction`) that silently captures user facts, preferences, and deadlines during natural conversation. Features semantic deduplication, confidence-scored storage, and consent-gated persistence. Extracted facts surface as “Remembered” pills in chat and persist across sessions.

### 2. Verifiable Hybrid RAG Engine
Multi-source ingestion (PDFs, Notes & Docs, YouTube transcripts, past conversations) combining dense vector similarity + lexical keyword search. Clickable `[S1]`–`[S5]` source citation badges ground every answer in the user’s own content. A strict `0.62` relevance floor on action intents prevents RAG noise from triggering tasks or reminders.

### 3. Conversational Workspace Execution
Natural language routing to Kanban **Tasks Board**, **Reminders**, and **Notes & Docs** with deterministic guardrails. Action intents (`create_task`, `remind_me`) skip RAG entirely and use a deterministic fallback that parses title/priority/due/offset from the user’s own words. Pure task/reminder commands face no document-context injection, eliminating hallucinated confirmations.

### 4. Proactive Multi-Modal Alerts
- **Incoming Call Overlay** with pulsing avatar, live call timer, and OS desktop notifications
- **Answer & Speak** readout via browser `SpeechSynthesis` TTS
- **Snooze 5m** and automated **Resend Email** reminders
- Custom `.mp3`/`.wav`/`.ogg`/`.m4a` song upload stored locally in **IndexedDB** (≤25 MB); choice='custom' + fileName in localStorage
- Ringtone engine uses a shared resumable AudioContext with gesture-unlock listeners (`pointerdown`/`keydown`/`click`), audible `0.001 → 0.35 → 0.001` envelope, and preset cadences (classic 440+480 Hz, marimba ascending, pulse triple-beep)

### 5. Command-Driven Action Launcher
- **Ctrl + K** Global keyboard-first Command Palette for instant cross-workspace search and zero-mouse navigation
- Deterministic slash commands: `/todo`, `/done`, `/play`, `/search`, `/open`, `/email`, `/digest`, `/note`
- `+ New Chat` always switches the active workspace view to `'chat'` from **every** view (`tasks`, `reminders`, `docs`, `memory`)

### 6. Adaptive UX & Privacy (BYOK)
- Adaptive themes: **Obsidian Dark** and **Warm Alabaster**
- URL-synced conversation history (`?c=<id>`)
- **BYOK** (Bring Your Own Key) Gemini API key configuration; key is per-request only, never logged or persisted

---

## Architecture

```text
       Next.js Client (Zustand + Web Audio/IndexedDB/TTS)
              │
              ▼  HTTPS/JSON
       ┌─────────────────────────────────────────────────────────────┐
       │                 Express API Server (/:3001)                 │
       │  ┌─────────────────────┐  ┌─────────────────────────────┐ │
       │  │ Intent Router       │  │  AI Service (tool-calling)  │ │
       │  │ • isPureActionIntent        │  │ • create_task / create_note │ │
       │  │ • isTaskReminderActionIntent│  │ • executeCreateNote         │ │
       │  │ • hasDocumentReference      │  │ • Deterministic fallback    │ │
       │  │ • ACTION_RAG_SCORE_THRESHOLD│  │ • save_memory               │ │
       │  └─────────────────────┘  └─────────────────────────────┘ │
       │  ┌─────────────────────┐  ┌─────────────────────────────┐ │
       │  │ Service Layer       │  │  PostgREST / pgvector       │ │
       │  │ • task.service.ts       │  │ • knowledge_docs + chunks   │ │
       │  │ • reminder.service.ts   │  │ • memories + vectors        │ │
       │  │ • knowledge.service.ts  │  │ • documents + HNSW indexes  │ │
       │  └─────────────────────┘  └─────────────────────────────┘ │
       │              │                       ▲                  │
       │              ▷  Supabase Auth (gotrue) ◄───────────────┘
       │              │                       │
       │              ▼                       ▼
       │   PostgreSQL 16 + pgvector (Docker)     Resend Email
       └─────────────────────────────────────────────────────────────┘
```

### Folder Tree

```text
.
├─ client/                Next.js 15 + React 19 + TypeScript + Zustand + Tailwind
├─ server/                Express + TypeScript (Node 20), Gemini/Ollama chat + tooling
│  ├─ src/
│  │  ├─ agents/          agent approval/orchestration layers
│  │  ├─ controllers/      API route handlers (chat, knowledge, reminder, etc.)
│  │  ├─ services/        core business logic (intent, action-fallback, knowledge, memory, etc.)
│  │  ├─ types/           shared Zod schemas & TypeScript interfaces
│  │  └─ routes/          Express router definitions
│  └─ supabase/migrations/ 18 PostgreSQL migrations (pgvector, HNSW, RLS, agent workflows)
├─ shared/                Zod schemas and helpers used by both client and server
├─ package.json           root scripts (install:all, dev:server, dev:client, test, typecheck, build:server, build:client)
└─ README.md              this file
```

---

## Setup, Environment Variables & Testing

### Local Setup

```powershell
# 1. Install everything
npm run install:all

# 2. Start the database stack (Docker Desktop must be running)
docker start m61-pg m61-pgrst m61-gotrue

# 3. Start the shim (required for Supabase auth)
node supabase/local-dev/m61-shim.mjs

# 4. Configure environment variables
#   - server/.env  (gitignored) — see env table below
#   - client/.env.local  (gitignored) — see env table below

# 5. Start the servers
npm run dev:server   # :3001  (tsx watch)
npm run dev:client   # :3002  (next dev, default :3000 then proxy to :3002)

# 6. Health checks
curl http://localhost:3001/health                 # 200
curl http://localhost:3001/api/health/schedulers  # 200
curl http://localhost:3002/                       # 200
```

### Environment Variables

#### Server — `server/.env` (gitignored)

| Variable | Required | Notes |
|---|---|---|
| `PORT` | no | default `3001` |
| `NODE_ENV` | no | `development` / `production` / `test` |
| `CORS_ORIGIN` | prod | comma-separated allowed origins |
| `SUPABASE_URL` | yes | local: `http://127.0.0.1:55437` (the shim) |
| `SUPABASE_ANON_KEY` | yes | public key |
| `SUPABASE_SERVICE_ROLE_KEY` | worker only | secret; never shipped to the client |
| `LLM_PROVIDER` | no | `auto` (default) • `gemini` • `ollama` • `mock` |
| `GEMINI_API_KEY` | chat | server-side only |
| `GEMINI_MODEL` | no | default `gemini-3.8-flash` |
| `GEMINI_BASE_URL` | no | OpenAI-compatible endpoint override |
| `OLLAMA_BASE_URL` / `OLLAMA_MODEL` | ollama | local chat/eval |
| `EMAIL_PROVIDER` | no | `auto` (default) • `resend` • `mock` |
| `RESEND_API_KEY` / `RESEND_FROM_EMAIL` | real email | placeholders; mock delivery if absent |
| `EMBEDDING_PROVIDER` | no | `auto` (default) • `gemini` • `ollama` • `mock` |
| `GEMINI_EMBEDDING_MODEL` | no | default `gemini-embedding-2` (1536-d) |
| `OLLAMA_EMBEDDING_MODEL` | ollama | `embeddinggemma` (768-d) |
| `EMBEDDING_TIMEOUT_MS` | no | embedding call timeout |
| `STORAGE_PROVIDER` | no | `supabase` (default) • `local` |
| `DOCUMENTS_BUCKET` / `LOCAL_STORAGE_DIR` | no | document storage target |
| `APP_BASE_URL` | no | links inside reminder emails |
| `WORKER_INTERVAL_MS`, `STALE_SECONDS`, `LEASE_TTL_SECONDS`, `BACKOFF_BASE_MS`, `BACKOFF_MAX_MS`, `MAX_RETRIES`, `WORKER_BATCH_SIZE` | no | scheduler tuning (defaults in `server/src/server.ts`) |

#### Client — `client/.env.local` (gitignored)

| Variable | Required | Notes |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | yes | public (point at the shim locally) |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | yes | public |
| `NEXT_PUBLIC_API_URL` | no | default `http://localhost:3001/api` |

> Never place `SUPABASE_SERVICE_ROLE_KEY`, `GEMINI_API_KEY` or `RESEND_API_KEY`
> in a `NEXT_PUBLIC_*` variable.

### Testing

```powershell
# Server — 701 Vitest unit & integration tests
npm test --prefix server        # 701/701
npm run typecheck --prefix server
npm run build --prefix server

# Client — 28 Vitest tests + typecheck + build
npm test --prefix client        # 28/28
npx --prefix client tsc --noEmit
npm run build --prefix client   # then restart the :3002 process
```

Server tests run against test doubles with a dead `SUPABASE_URL` — they can never touch a live database. Client tests cover `api.ts` (bearer attachment, error sanitization, 401 handling), `AuthGate`, the Kanban board (status/priority rendering + mutations), and the chat message list with `[S#]` citation rendering.

### npm Scripts (root)

| Script | Command |
|---|---|
| `npm run install:all` | `npm install` + `npm install --prefix server` + `npm install --prefix client` |
| `npm run dev:server` | `tsx watch` API on `:3001` |
| `npm run dev:client` | `next dev` (default :3000, proxies to :3002) |
| `npm run build:server` | `tsc` then `npm start --prefix server` |
| `npm run build:client` | `next build --prefix client` |
| `npm run typecheck` | server + client `tsc --noEmit` |
| `npm test` | server Vitest suite (701 tests / 46 files) |

---

## Known Limitations

- **Resend email delivery** needs a real `RESEND_API_KEY` + `RESEND_FROM_EMAIL`; otherwise the mock provider sends nothing.
- **Google OAuth** needs real Google Cloud credentials (placeholders locally).
- `npm audit` reports Zod-related advisories requiring a Zod 4 major upgrade.
- No rate limiting / `helmet` yet; recommended before public deployment.
- Custom ringtone upload is limited to ≤25 MB and extensions `.mp3`/`.wav`/`.ogg`/`.m4a`.
- IndexedDB storage is browser-dependent; fallback to Data-URL path when IndexedDB unavailable.

See `PROJECT_STATUS_REPORT.md` for the full evidence-based status.

---

## Committing This Update

```powershell
git status -s   # should show ONLY README.md modified/added
git add README.md
git commit -m "docs: update README with full architecture, features, and setup guide"
```
