# Cortex Backend Architecture

Status: Stage 1–9 implemented. This document describes how the backend is put
together, what each external service costs, what works without credentials,
and where the honest limits are.

## 1. Where the project started

At the beginning of this workstream the repository contained only the frontend
preview: a single client component (`src/app/page.tsx`) with hard-coded demo
data, five CSS files, `layout.tsx`, and Next.js configuration. There was no
authentication, database, persistence, API, AI integration, WhatsApp
integration, knowledge pipeline, or test suite. The README explicitly said so.

## 2. Architecture overview

```
Browser (frontend workstream)
   │  cookie session (HttpOnly) + JSON over /api/*
   ▼
Next.js 15 App Router route handlers (Node runtime, src/app/api/**)
   │  route() wrapper → validation (zod) → auth/role guards → service layer
   ▼
Service layer (src/lib/**)
   ├── auth/          scrypt password hashing, opaque DB-backed sessions, RBAC guards
   ├── workspaces/    tenant boundary; every query filters by workspace_id
   ├── agent/         agent config, tone mapping, prompt construction
   ├── knowledge/     extraction (txt/md/csv/json/pdf/docx/html), chunking, BM25 retrieval
   ├── ai/            OpenAI-compatible Chat Completions client (keys stay server-side)
   ├── conversations/ conversation store + inbound message processor (RAG + reply)
   ├── whatsapp/      Cloud API client, encrypted tenant tokens, webhook verify/parse
   ├── jobs/          DB-backed job queue with attempts/backoff + runner
   ├── analytics/     usage + conversation metrics computed from stored rows
   └── security/      AES-256-GCM secret encryption, rate limiting, SSRF protection
   ▼
Drizzle ORM (src/lib/db) → libSQL (local SQLite file in dev, Turso in production)
```

### Key design decisions

| Decision | Why |
| --- | --- |
| **libSQL + Drizzle** | Works with zero credentials locally (`file:./data/cortex.db`) and the same schema/migrations run on Turso's free tier in production/serverless. |
| **Route handlers own their auth checks** | Every workspace-scoped handler calls `requireWorkspace()`, which resolves the session from the cookie and verifies membership/role against the DB. Unknown and foreign workspaces both return `404`, so IDs cannot be enumerated. |
| **Opaque server-side sessions** | A 256-bit random token lives in an `HttpOnly; SameSite=Lax` cookie; only its SHA-256 hash is stored in `sessions`. Logout revokes it server-side. |
| **scrypt password hashing** | Node built-in, no native dependency, per-user salt, constant-time compare. |
| **Per-workspace WhatsApp credentials** | Each workspace connects its own WhatsApp Business Account through Meta Embedded Signup. The resulting access token is encrypted with AES-256-GCM (`ENCRYPTION_KEY`) and never returned by any API. Access tokens are never accepted from the browser. |
| **No faked states** | A message is `sent` only when the Graph API accepted it, and `delivered`/`read` only when Meta's webhook says so. When AI is not configured or fails, no outbound message is created — the conversation is marked `needs_human` with a concrete `handoffReason`. |
| **DB-backed job queue** | Inbound processing is persisted as a job. Jobs run inline during webhook handling (before the `200` is returned) and any job left queued or re-queued after an unexpected error can be drained through the protected `/api/internal/jobs/run` endpoint (cron). |
| **Lexical retrieval (BM25) in TypeScript** | RAG works with no embedding provider or extra credentials. Chunks are scoped to the workspace and scored against the customer's message. An embeddings provider can replace `src/lib/knowledge/retrieval.ts` later without changing the API. |

### Tenant isolation

Every domain table has a `workspace_id`. Service functions always receive the
workspace id from `requireWorkspace()` (never from a request body) and include
it in `WHERE` clauses, including updates/deletes by child id. Webhook routing
maps Meta's `phone_number_id` to exactly one workspace connection. Tests cover
cross-workspace reads/writes.

### Error format

All JSON APIs return errors as:

```json
{ "error": { "code": "VALIDATION_ERROR", "message": "…", "details": [{ "path": "email", "message": "Invalid email address" }] } }
```

`details` is optional. Unexpected errors return `500 INTERNAL_ERROR` with a
generic message; details are logged server-side only.

## 3. Required services and cost / free-tier options

| Service | Used for | Required now? | Free tier / cost |
| --- | --- | --- | --- |
| **libSQL / Turso** | Production database | No (local file works) | Turso free: 500 databases, 9 GB storage, 1B row reads/mo. Paid from ~$8.94/mo. Any Node host with a persistent disk can use the SQLite file instead. |
| **Vercel Hobby** (or any Node host) | Hosting Next.js + route handlers + cron | No (runs locally) | Hobby free (non-commercial), Pro $20/user/mo. Cron on Hobby: once per day; Pro: up to every minute. Any VPS works too. |
| **LLM provider** (OpenAI, OpenRouter, Groq, local Ollama, …) | Generating agent replies and test previews | Only for AI replies | Pay-as-you-go; e.g. OpenAI `gpt-4o-mini` is cents per thousand short replies. OpenRouter/Groq have free or low-cost models. Ollama is free locally (`AI_BASE_URL=http://localhost:11434/v1`). |
| **Meta WhatsApp Business Cloud API** | Receiving/sending WhatsApp messages | Only for real WhatsApp traffic | Cloud API conversations are billed per-message/per-conversation by Meta (varies by country/category; service conversations have a free tier). A Meta Business account and a phone number not registered to the consumer WhatsApp app are required. |
| **Meta app (developers.facebook.com)** | Embedded Signup, webhooks, app secret | Only for WhatsApp | Free. Needs a public HTTPS webhook URL (use a tunnel in dev). |
| **Embeddings provider** | Optional upgrade to retrieval | No | Not used. Lexical BM25 works without one. Adding embeddings would cost ~$0.02–$0.13 per 1M tokens (e.g. OpenAI `text-embedding-3-small`). |
| **Object storage (S3/R2)** | Optional for large source files | No | Source text is stored in the DB (bounded). Adding R2/S3 costs ~$0.015/GB/mo; unnecessary at current limits. |
| **Email provider (Resend/Postmark)** | Not implemented (accounts use email + password; invitations require an existing account) | No | Free tiers exist if magic links/email invites are added later. |

No service is required to run the backend locally other than Node.js 20+.
AI and WhatsApp features turn on only when their env vars are present.

## 4. Features that work without external credentials

- Registration, login, logout, session inspection, workspace creation and
  membership/role management.
- Agent configuration, activation gating, prompt preview data.
- Knowledge base: manual text, FAQ, public URL import, file upload
  (TXT/MD/CSV/JSON/PDF/DOCX), chunking, search, delete, re-ingest.
- Conversations and messages: listing, filtering, detail view, status and
  AI/human handoff controls, read tracking.
- Analytics and AI/WhatsApp usage views (show real zeroes until data exists).
- Health endpoint showing which integrations are configured (names only).
- Webhook endpoint rejects traffic honestly until `META_APP_SECRET` is set.
- Knowledge search and retrieval work without an AI key.

What needs credentials:

| Capability | Needs |
| --- | --- |
| AI-generated replies / agent test preview | `AI_API_KEY` + `AI_MODEL` (+ optional `AI_BASE_URL`) |
| WhatsApp connection via Embedded Signup | `META_APP_ID`, `META_APP_SECRET`, `META_CONFIG_ID`, `ENCRYPTION_KEY` |
| Receiving webhooks | `META_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, a connected workspace, public HTTPS URL |
| Sending WhatsApp messages | Connected workspace (encrypted token) |
| Background/cron job retries | `CRON_SECRET` |

## 5. Environment variables

| Variable | Required | Notes |
| --- | --- | --- |
| `DATABASE_URL` | No (default `file:./data/cortex.db`) | Local SQLite file or remote `libsql://`/`https://` URL. |
| `DATABASE_AUTH_TOKEN` | With remote DB | Turso token. |
| `ENCRYPTION_KEY` | For WhatsApp connect | 32-byte base64, 64-char hex, or passphrase (derived with scrypt). |
| `SESSION_TTL_DAYS` | No (30) | Session lifetime. |
| `COOKIE_SECURE` | No | `true`/`false` override; default Secure in production. |
| `AI_API_KEY` (or `OPENAI_API_KEY`) | For AI | Server-side only. |
| `AI_MODEL` | With AI key | Default `gpt-4o-mini`. |
| `AI_BASE_URL` | No | Default `https://api.openai.com/v1`; works with OpenRouter, Groq, Ollama, etc. |
| `AI_PROVIDER` | No | Label for analytics; derived from base URL otherwise. |
| `AI_MAX_OUTPUT_TOKENS` | No (700) | Cap per reply. |
| `WHATSAPP_VERIFY_TOKEN` | For webhooks | You choose it; enter the same value in Meta's webhook settings. |
| `META_APP_SECRET` | For webhooks + signup | Never sent to the browser. |
| `META_APP_ID` | For Embedded Signup | Public identifier, returned by the WhatsApp status endpoint. |
| `META_CONFIG_ID` | For Embedded Signup | Public configuration id. |
| `WHATSAPP_API_VERSION` | No (`v23.0`) | Graph API version. |
| `CRON_SECRET` | For job runner endpoint | Shared secret. |
| `APP_URL` | No | Deployment origin. |

All variables are documented with comments in `.env.example`. Secrets are read
only in server modules; no `NEXT_PUBLIC_*` secret variables exist.

## 6. Security controls

- **Secrets**: never returned by APIs or logged; WhatsApp tokens encrypted at
  rest; AI key read only in the server-side provider module.
- **Sessions**: random 256-bit tokens, SHA-256 hashed at rest, expiry enforced,
  revoked on logout, cookie `HttpOnly`, `SameSite=Lax`, `Secure` in production.
- **CSRF**: cookie-authenticated state-changing requests with a mismatched
  `Origin` are rejected (`403 CSRF_ORIGIN_MISMATCH`); JSON endpoints require
  `Content-Type: application/json`, which cross-origin forms cannot send.
- **Authorization**: workspace membership + role hierarchy (`owner > admin >
  member`) checked per route; role matrix in `docs/API_CONTRACT.md`.
- **Webhooks**: `X-Hub-Signature-256` HMAC-SHA256 verified against the raw body
  with constant-time comparison; invalid signatures get `401`; unknown phone
  numbers are logged and ignored, never attached to a guessed workspace.
- **SSRF**: URL imports allow only `http(s)`, reject credentials in URLs,
  localhost/private/link-local/loopback/multicast targets, validate every DNS
  answer, re-validate redirects (max 3), enforce timeout (10 s) and size cap.
- **Uploads**: size cap (5 MB), extension allowlist, text extraction failures
  reported as errors; file bytes are not served back to browsers.
- **Rate limits**: login/registration, AI test calls, knowledge creation, and
  message sending are rate-limited per IP/user (in-memory token window per
  server instance — see limitations).
- **Input validation**: zod schemas on every request body/query; capped field
  lengths; request size limits.
- **Idempotency**: inbound WhatsApp messages are deduplicated by Meta's message
  id; duplicate webhook deliveries do not create duplicate messages or replies.

## 7. Deliberate limitations (current stage)

- Rate limiting is per-process in memory. A multi-instance deployment should
  move the counters to the database or Redis; the interface
  (`src/lib/security/rate-limit.ts`) is isolated for that swap.
- WhatsApp connection uses Embedded Signup code exchange; manual token entry
  is intentionally unsupported. Until a Meta app is configured, the UI must
  keep showing "not connected".
- Inbound processing runs inline in the webhook request. This keeps the stack
  simple; for very slow AI providers a dedicated worker consuming the `jobs`
  table via `/api/internal/jobs/run` is recommended. AI failures hand off to a
  human instead of being retried automatically (no reply is ever fabricated).
- Non-text WhatsApp messages (images, audio, documents) are stored as a
  placeholder body and handed to a human; no media download/transcription.
- Resolution rate reflects current conversation statuses, not historical
  transitions (no status-change event log).
- Team invitations require the invited person to have registered already;
  email delivery is not implemented.
- Lexical retrieval is language-agnostic on tokenization but the stop-word list
  is English. Non-English content still indexes and matches content words.
- No billing/payment integration; workspace plan is always `free`.
