# Cortex

Cortex is a multi-tenant AI messaging-agent platform. Each workspace connects its own WhatsApp Business number, configures an assistant, adds approved business knowledge, and reviews conversations from one dashboard.

## Product direction

- Email-based account authentication
- Per-workspace AI agent instructions and personality
- Official WhatsApp Business Platform / Cloud API integration
- Knowledge sources: PDFs, documents, FAQs, and public website pages
- Conversation inbox, AI handoff, and human takeover
- Tenant isolation, auditability, and privacy controls

## Current status

The backend is implemented in this repository and covered by tests:

- Email + password accounts, opaque server-side sessions (`HttpOnly` cookie), logout, session bootstrap
- Workspaces, membership and role-based access control (`owner > admin > member`), strict tenant isolation
- Agent configuration, handoff keywords, activation gating and a real AI test preview
- Knowledge base: text, FAQ, public URL import (SSRF-guarded) and file upload (TXT/MD/CSV/JSON/PDF/DOCX), chunking and lexical BM25 retrieval
- WhatsApp Cloud API: Embedded Signup code exchange, AES-256-GCM encrypted per-workspace tokens, webhook verification and processing
- Conversations: AI replies grounded in workspace knowledge, delivery status tracking from Meta webhooks, human replies, AI pause/takeover, handoff on every failure (no fabricated replies)
- Analytics and AI/WhatsApp usage computed from stored rows
- DB-backed job queue with a cron-protected runner
- Health endpoint that reports configuration flags without exposing secrets

The public root route now provides a product landing page, while the authenticated dashboard lives at `/app`. The dashboard has a live integration with the backend: session-based registration/login, workspace and agent settings, analytics, knowledge sources and uploads, conversation history, human replies, AI pause/resume, and the Meta Embedded Signup browser flow. The WhatsApp flow still requires a configured Meta app and a real business account for end-to-end verification. Production deployment and credential setup are not complete.

## Tech stack

- Next.js 15 App Router route handlers (Node runtime)
- Drizzle ORM + `@libsql/client` (local SQLite file in development, Turso-compatible in production)
- zod for validation
- Vitest for unit and integration tests (route handlers are invoked directly, with network calls stubbed)

## Local development

Requires Node.js 22.12+ (Vitest 5 requirement).

```bash
npm install
cp .env.example .env.local   # optional; sensible local defaults are built in
npm run dev
```

`npm run dev` runs database migrations and then starts Next.js. Open http://localhost:3000. By default data is stored in `data/cortex.db` (git-ignored).

No external credentials are needed to run the backend locally. Registration, workspaces, agent settings, knowledge ingestion/search, conversation review, human replies (store + attempt), analytics, and health all work without them. AI replies and real WhatsApp traffic turn on only when the relevant environment variables are configured:

- **AI**: `AI_API_KEY` (or `OPENAI_API_KEY`), `AI_MODEL`, optional `AI_BASE_URL` / `AI_PROVIDER` / `AI_MAX_OUTPUT_TOKENS`
- **WhatsApp**: `META_APP_ID`, `META_APP_SECRET`, `META_CONFIG_ID`, `WHATSAPP_VERIFY_TOKEN`, `ENCRYPTION_KEY`, optional `WHATSAPP_API_VERSION`
- **Database (production)**: `DATABASE_URL`, `DATABASE_AUTH_TOKEN`
- **Cron runner**: `CRON_SECRET`
- **Other**: `APP_URL`, `SESSION_TTL_DAYS`, `COOKIE_SECURE`

All variables are documented in `.env.example` and `docs/BACKEND_ARCHITECTURE.md`. Secrets are server-side only; never commit real credentials.

## Scripts

| Script | Purpose |
| --- | --- |
| `npm run dev` | Apply migrations, then start the dev server |
| `npm run dev:next` | Start the dev server without running migrations |
| `npm run build` | Production build (type-checks and lints) |
| `npm run start` | Serve the production build |
| `npm run lint` | ESLint (flat config) |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run test` | Run the Vitest suite once |
| `npm run test:watch` | Run Vitest in watch mode |
| `npm run db:generate` | Generate a Drizzle migration from the schema |
| `npm run db:migrate` | Apply pending migrations to `DATABASE_URL` |

## Backend documentation

- [`docs/API_CONTRACT.md`](docs/API_CONTRACT.md) — endpoints, request/response shapes, roles, error codes, webhook processing, and frontend integration notes
- [`docs/BACKEND_ARCHITECTURE.md`](docs/BACKEND_ARCHITECTURE.md) — architecture, design decisions, service costs, environment variables, security controls, and current limitations

## Testing

```bash
npm run test
```

The suite covers auth/sessions, workspace isolation and RBAC, agent configuration and AI preview, knowledge ingestion/retrieval/SSRF/upload handling, WhatsApp connect/disconnect, webhook signature checks and processing, conversation listing/replies/handoffs, analytics/usage, cron jobs, and health. Each test worker uses a temporary SQLite database and stubs outbound network calls, so tests do not need credentials or internet access.

## Production integrations to configure

1. Database: point `DATABASE_URL` (and `DATABASE_AUTH_TOKEN`) at a libSQL/Turso database and run `npm run db:migrate` during deploy.
2. AI model provider: set `AI_API_KEY` and `AI_MODEL` (any OpenAI-compatible endpoint via `AI_BASE_URL`).
3. Meta app + WhatsApp Cloud API: configure Embedded Signup, `ENCRYPTION_KEY`, webhook URL `/api/webhooks/whatsapp`, verify token and app secret.
4. Job runner: set `CRON_SECRET` in the deployment environment. The included `.github/workflows/cortex-cron.yml` calls `GET /api/internal/jobs/run` every five minutes; add GitHub Actions repository secrets `CORTEX_APP_URL` (the deployed origin, without a trailing slash) and `CORTEX_CRON_SECRET` (the same value as `CRON_SECRET`). You can also run it manually with `workflow_dispatch`.
5. Hosting: set `APP_URL` (and `COOKIE_SECURE=true` behind HTTPS).

See `docs/BACKEND_ARCHITECTURE.md` for current limitations (e.g. in-memory rate limiting, inline webhook processing, no media download/transcription).

Never commit provider secrets. Use deployment environment variables and keep Meta access tokens server-side. Verify Meta webhook signatures and enforce workspace ownership for every read/write operation.
