# AI Task Assistant (PA-using-CR)

A full-stack AI personal assistant: natural-language chat that creates and
updates tasks, schedules reminder emails, extracts long-term memories, and
answers questions over an uploaded document Knowledge Base with `[S#]`
citations.

- **Client** — Next.js 15 + React 19 + TypeScript + Zustand + Tailwind
- **Server** — Express + TypeScript (Node ≥ 20), OpenAI-compatible Gemini/Ollama
  chat with tool calling, background schedulers
- **Worker** — supervised background process (reminders, memory extraction,
  document processing, agent workflows)
- **Database** — PostgreSQL 16 + pgvector (Docker), Supabase Auth (gotrue) +
  PostgREST, Row-Level Security on every user table

---

## 1. Architecture

```
┌────────────────────┐      HTTPS/JSON       ┌──────────────────────┐
│  Next.js client    │ ────────────────────► │  Express API server  │
│  :3002 (start)     │  Bearer Supabase JWT  │  :3001               │
└─────────┬──────────┘                       └──────────┬───────────┘
          │ Supabase Auth (gotrue :55435)              │ service-role client
          ▼                                            ▼
┌──────────────────────────────────────────────────────────────────┐
│  PostgreSQL 16 + pgvector  (container m61-pg, host port 55434)   │
│  public.*: users, tasks, messages, reminders, memories,         │
│  documents, document_chunks, agent_runs/steps/approvals,        │
│  scheduler_heartbeats, … (17 tables, RLS on all)                │
│  PostgREST (m61-pgrst :55436)  ←  shim :55437 (SUPABASE_URL)    │
└──────────────────────────────▲───────────────────────────────────┘
                               │
                    ┌──────────┴────────────┐
                    │  worker:supervised     │  ← reminders, memory
                    │  (separate process)    │    extraction, documents,
                    └───────────────────────┘    agent workflows
```

Three deployable units (`server/`, worker inside `server/`, `client/`) plus a
local Supabase-style stack under `supabase/local-dev/`. `shared/` holds Zod
schemas and helpers used by both sides.

### Local ports

| Port | Component |
|---|---|
| `55434` | PostgreSQL (`m61-pg`, db `task_assistant`) |
| `55435` | Supabase gotrue / Auth (`m61-gotrue`) |
| `55436` | PostgREST (`m61-pgrst`) |
| `55437` | **Local shim** (`supabase/local-dev/m61-shim.mjs`) — the `SUPABASE_URL` front door; routes `/rest/v1` → 55436 and `/auth/v1` → 55435 |
| `3001` | Express API server |
| `3002` | Next.js frontend (`next start`) |
| `11434` | Ollama (optional; local 768-dim embeddings) |

---

## 2. Prerequisites

- Node.js ≥ 20 (developed on 22) + npm
- Docker Desktop (for the `m61-*` containers)
- Optional: [Ollama](https://ollama.com) with `embeddinggemma` for local
  768-dimension embeddings

---

## 3. Local startup

### 3.1 Database stack (Docker)

The three containers already exist locally (data lives in the `m61-pgdata`
volume — **never drop it**):

```powershell
docker start m61-pg m61-pgrst m61-gotrue
```

All migrations `0001`–`0018` are applied to `task_assistant`. If you need to
apply a migration manually:

```powershell
docker cp supabase/migrations/<file>.sql m61-pg:/tmp/mig.sql
docker exec m61-pg psql -U postgres -d task_assistant -v ON_ERROR_STOP=1 -f /tmp/mig.sql
```

Verify the whole schema (read-only, 262 assertions, raises `EXCEPTION` on any
failure):

```powershell
npm run verify:migrations --prefix server
```

### 3.2 The `:55437` shim

The backend's `SUPABASE_URL` points at the shim, which fans out to gotrue and
PostgREST. **Without it the server and worker log `TypeError: fetch failed`.**

```powershell
node supabase/local-dev/m61-shim.mjs
```

### 3.3 Server (`:3001`)

```powershell
npm install --prefix server
# configure server/.env first (see §4) — SUPABASE_URL=http://127.0.0.1:55437
npm run dev --prefix server        # tsx watch
# or production-style:
npm run build --prefix server
npm start --prefix server
```

### 3.4 Worker (supervised)

```powershell
npm run worker:supervised --prefix server
```

The supervisor restarts the worker on crash and records scheduler heartbeats
(visible via `GET /api/health/schedulers`). It needs
`SUPABASE_SERVICE_ROLE_KEY` in `server/.env`.

### 3.5 Client (`:3002`)

```powershell
npm install --prefix client
# configure client/.env.local first (see §4)
npm run build --prefix client
npx --prefix client next start -p 3002     # serves client/.next on :3002
# development:
npm run dev --prefix client                # next dev (default :3000)
```

> After re-running `npm run build` in `client/`, restart the `next start`
> process — a new `.next` build is only picked up on restart.

### 3.6 Health checks

```powershell
curl http://localhost:3001/health                 # 200
curl http://localhost:3001/api/health/schedulers  # 200 — per-scheduler ok/last_error
curl http://localhost:3002/                       # 200 — frontend
```

---

## 4. Environment variables

### Server — `server/.env` (gitignored)

| Variable | Required | Notes |
|---|---|---|
| `PORT` | no | default `3001` |
| `NODE_ENV` | no | `development` / `production` / `test` |
| `CORS_ORIGIN` | prod | comma-separated allowed origins |
| `SUPABASE_URL` | yes | local: `http://127.0.0.1:55437` (the shim) |
| `SUPABASE_ANON_KEY` | yes | public key |
| `SUPABASE_SERVICE_ROLE_KEY` | worker only | secret; never shipped to the client |
| `LLM_PROVIDER` | no | `auto` (default) \| `gemini` \| `ollama` \| `mock` — chat provider selection, independent of `NODE_ENV`; invalid values fail fast at startup |
| `GEMINI_API_KEY` | chat | server-side only |
| `GEMINI_MODEL` | no | default `gemini-3.8-flash` |
| `GEMINI_BASE_URL` | no | OpenAI-compatible endpoint override |
| `OLLAMA_BASE_URL` / `OLLAMA_MODEL` | ollama | local chat/eval |
| `EMAIL_PROVIDER` | no | `auto` (default) \| `resend` \| `mock` — `resend` without credentials degrades to `mock` with a warning |
| `RESEND_API_KEY` / `RESEND_FROM_EMAIL` | real email | placeholders ⇒ mock delivery (no real emails sent) |
| `EMBEDDING_PROVIDER` | no | `auto` (default) \| `gemini` \| `ollama` \| `mock` — unknown values raise a typed error |
| `GEMINI_EMBEDDING_MODEL` | no | default `gemini-embedding-2` (1536-d) |
| `OLLAMA_EMBEDDING_MODEL` | ollama | `embeddinggemma` (768-d) |
| `EMBEDDING_TIMEOUT_MS` | no | embedding call timeout |
| `STORAGE_PROVIDER` | no | `supabase` (default) \| `local` |
| `DOCUMENTS_BUCKET` / `LOCAL_STORAGE_DIR` | no | document storage target |
| `APP_BASE_URL` | no | links inside reminder emails |
| `WORKER_INTERVAL_MS`, `STALE_SECONDS`, `LEASE_TTL_SECONDS`, `BACKOFF_BASE_MS`, `BACKOFF_MAX_MS`, `MAX_RETRIES`, `WORKER_BATCH_SIZE` | no | scheduler tuning (defaults shown in `server/src/server.ts`) |

### Client — `client/.env.local` (gitignored)

| Variable | Required | Notes |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | yes | public (point at the shim locally) |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | yes | public |
| `NEXT_PUBLIC_API_URL` | no | default `http://localhost:3001/api` |

Never place `SUPABASE_SERVICE_ROLE_KEY`, `GEMINI_API_KEY` or `RESEND_API_KEY`
in a `NEXT_PUBLIC_*` variable.

---

## 5. Database migrations (`supabase/migrations/`)

All 18 migrations are applied to the local `task_assistant` database:

| # | File | Purpose |
|---|---|---|
| 0001 | `init` | `users`, `tasks`, `messages`, enums, RLS, auth trigger |
| 0002 | `auth_hardening` | `users.id → auth.users.id` FK, profile sync |
| 0003 | `scheduled_reminders` | `reminders`, atomic claim/recover RPCs |
| 0004 | `google_auth` | Google identity, `integration_grants` |
| 0005 | `memory_engine` | `memories` (`vector(1536)` + HNSW), settings, extraction jobs |
| 0006 | `memory_extraction_index_constraints` | claim/user indexes |
| 0007 | `memory_dedupe_unique_index` | partial UNIQUE dedupe + audit table |
| 0008 | `match_memories_category_and_conflict_link` | category filter, `conflict_with` |
| 0009 | `match_memories_hybrid_lexical` | hybrid vector + full-text `match_memories` |
| 0010 | `service_role_worker_grants` | least-privilege worker grants |
| 0011 | `documents_schema` | `documents`, `document_chunks` (`vector(1536)` + HNSW), jobs, `match_document_chunks` |
| 0012 | `documents_storage` | private `documents` bucket + storage policies (no-op without a `storage` schema) |
| 0013 | `agent_workflows` | `agent_runs/steps/approvals/audit_events`, owner triggers, RLS |
| 0014 | `agent_workflow_leases` | step claim leases |
| 0015 | `agent_workflow_retry` | retry scheduling |
| 0016 | `agent_workflow_atomic_claim` | `atomic_step_claim()` RPC |
| 0017 | `scheduler_heartbeats` | heartbeat table + service-role grants |
| 0018 | `embedding_dimension_support` | parallel **768-d** space: `embedding_768` columns, 2 HNSW indexes, `match_*_768` RPCs, relaxed dimension CHECKs |

**Verification:** `npm run verify:migrations --prefix server` runs
`supabase/local-dev/verify_migrations_0001_0018.sql` — a read-only
(`BEGIN READ ONLY … ROLLBACK`), idempotent script asserting every table,
vector column, index, RPC, CHECK constraint, RLS flag and policy from
`0001`–`0018`. Any failed assertion raises an explicit `EXCEPTION` and psql
exits non-zero.

**Embedding spaces (0018):** Gemini (`gemini-embedding-2`) writes 1536-d
vectors to `embedding`; Ollama (`embeddinggemma`) writes 768-d vectors to
`embedding_768`. The two spaces never mix — queries against the wrong space
are rejected with `SPACE_MISMATCH` (HTTP 400) before any RPC call. Use
`npm run reembed --prefix server -- '--all'` to migrate rows between spaces.

---

## 6. npm scripts

### Root

| Script | Command |
|---|---|
| `npm run install:all` | install root + server + client |
| `npm run dev:server` / `dev:client` | dev servers |
| `npm run build:server` / `build:client` | production builds |
| `npm run typecheck` | server + client `tsc --noEmit` |
| `npm test` | server test suite |

### Server (`server/`)

| Script | Purpose |
|---|---|
| `npm test` / `npm run test:watch` | Vitest suite (**701 tests / 46 files**) |
| `npm run typecheck` | `tsc --noEmit` for source **and** tests |
| `npm run build` / `npm start` | compile / run the API |
| `npm run dev` | `tsx watch` API on `:3001` |
| `npm run worker` / `worker:dev` | worker (single run / watch) |
| `npm run worker:supervised` | worker under a crash-restarting supervisor |
| `npm run start:worker` / `start:worker:supervised` | compiled worker entry points |
| `npm run verify:migrations` | run the 0001–0018 read-only schema verification |
| `npm run reembed` | re-embed documents/memories into the active space (add `'--' --all --dry-run` to preview; PowerShell 5.1 needs the quoted `'--'`) |
| `npm run smoke:embeddings[:gemini\|:ollama]` | embedding provider smoke tests |
| `npm run eval:documents[:self-check]` | document-RAG evaluation (opt-in, needs `EVAL_*` vars) |

### Client (`client/`)

| Script | Purpose |
|---|---|
| `npm test` | Vitest + React Testing Library (**28 tests / 4 files**) |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run build` / `npm start` | Next.js production build / serve |
| `npm run dev` | `next dev` |
| `npm run lint` | `next lint` |

---

## 7. Tests & quality gates

```powershell
# server
npm test --prefix server          # 701/701
npm run typecheck --prefix server
npm run build --prefix server

# client
npm test --prefix client          # 28/28
npx --prefix client tsc --noEmit
npm run build --prefix client     # then restart the :3002 process
```

Server tests run against test doubles with a dead `SUPABASE_URL`
(`server/tests/setup.ts`) — they can never touch a live database. Client
tests cover `api.ts` (bearer attachment, error sanitization, 401 handling),
`AuthGate`, the Kanban board (status/priority rendering + mutations), and the
chat message list with `[S#]` citation rendering.

---

## 8. Known limitations

- **Resend email delivery** needs a real `RESEND_API_KEY` +
  `RESEND_FROM_EMAIL`; otherwise the mock provider sends nothing.
- **Google OAuth** needs real Google Cloud credentials (placeholders locally).
- `npm audit` reports Zod-related advisories requiring a Zod 4 major upgrade.
- No rate limiting / `helmet` yet; recommended before public deployment.

See `PROJECT_STATUS_REPORT.md` for the full evidence-based status.
