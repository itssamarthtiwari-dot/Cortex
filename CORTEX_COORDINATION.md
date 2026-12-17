# Cortex — Shared Coordination

This file is the source of truth for work split between the local OpenCode agent and the ChatGPT frontend workstream.

## Product goal

Cortex is a standalone web app for creating and managing an AI assistant that can respond to people messaging a connected WhatsApp Business number. The portfolio is only a future entry point. Do not modify the portfolio while building Cortex.

Build real functionality incrementally. Never present a placeholder, mock response, or unconnected button as a working integration.

## Who owns what

### OpenCode — backend and infrastructure

Own backend implementation, database and migrations, authentication/session handling, workspace isolation and authorization, AI orchestration, conversation processing, official WhatsApp Business Platform integration, webhook verification and processing, message delivery, knowledge ingestion/retrieval backend, server-side validation, security controls, and backend tests.

OpenCode may create or change backend files, schema/migrations, server routes, service modules, backend configuration, and backend tests. Coordinate before changing shared types or frontend-owned files.

### ChatGPT — frontend and product experience

Own dashboard UX, responsive layouts, login/signup and onboarding interfaces, agent configuration and preview UI, conversation inbox and human-handoff UI, knowledge-base UI, WhatsApp connection/setup UI, frontend API integration, client-side validation, loading/empty/error/success states, accessibility, and frontend tests.

ChatGPT should avoid editing backend implementation, database migrations, secrets/configuration, and server-only modules unless explicitly agreed.

### User — product owner

The user makes product decisions and supplies credentials directly to the relevant local environment or provider dashboard. Never ask the user to paste API keys, access tokens, passwords, session cookies, or webhook secrets into chat, GitHub issues, commits, or this file.

## Coordination rules

1. GitHub is the shared source of truth. Use issues for tasks/decisions, branches for implementation, and pull requests for review.
2. Never commit directly to `main`. Use one focused branch and one PR per coherent task.
3. Branch names: `backend/<task>`, `frontend/<task>`, or `coordination/<task>`.
4. Before starting, check open PRs, recent commits, and this file. Do not overwrite or revert another agent's work.
5. Keep ownership boundaries. If a change crosses frontend/backend boundaries, first write down the API contract in the PR or issue and get agreement.
6. Keep PRs small and independently reviewable. Include summary, changed areas, tests actually run, environment requirements, and known gaps.
7. Do not merge unreviewed work. Run the relevant checks locally and report the exact commands/results. Never claim a test passed unless it was run.
8. If blocked, add a GitHub issue or PR comment with the blocker, evidence, and the smallest decision needed.
9. After merging a dependency, sync the local checkout before starting dependent work.
10. Keep `main` buildable. No real customer messaging until auth, workspace isolation, consent/authorization, webhook verification, and delivery safeguards are in place.

## File ownership boundaries

| Area | Primary owner | Coordination |
|---|---|---|
| `src/app/**` UI components/pages | ChatGPT | OpenCode only changes server route files if agreed |
| `src/client/**` | ChatGPT | Shared API types must match backend contract |
| `src/server/**`, backend services | OpenCode | ChatGPT consumes documented interfaces |
| `app/api/**` or route handlers | OpenCode | Agree request/response schemas first |
| DB schema, migrations, repositories | OpenCode | Announce breaking changes before implementation |
| `*.test.*` / test suites | Each owner for owned area | Cross-stack tests coordinated |
| `CORTEX_COORDINATION.md` | Shared | Update status/decisions when work changes |

If the actual repository structure differs, preserve these ownership principles and update this table together.

## API contract agreement

Before frontend integration, OpenCode should publish a short API contract covering:

- Base path and versioning approach.
- Authentication method, session cookie behavior, CSRF protection if applicable, and logout/session expiry.
- Standard success and error response envelopes.
- Workspace selection and server-side authorization rules.
- Pagination, filtering, sorting, and stable identifiers.
- Request validation and rate limits.
- Upload limits and accepted file types.
- Webhook-only endpoints versus browser-facing endpoints.
- Local development origin/proxy/CORS expectations.

For each endpoint document: method, path, auth requirement, request body/query, success response, error responses, and example payloads. Keep shared TypeScript types in a mutually agreed location. The existing `src/client/api.ts` transport PR is intentionally generic until this contract exists.

## Suggested implementation order

1. Agree on data model and API contract.
2. Implement authentication, sessions, workspace isolation, and persistence.
3. Connect frontend signup/login and first-run onboarding.
4. Implement agent configuration persistence and safe AI response pipeline.
5. Implement conversation persistence and inbox APIs/UI.
6. Implement knowledge upload/ingestion/retrieval and UI.
7. Implement official WhatsApp Business Platform onboarding, webhooks, and delivery.
8. Add end-to-end tests, operational safeguards, monitoring, and deployment readiness.

Do not start live WhatsApp messaging before the security and authorization foundations are complete.

## Local OpenCode setup

From the local Cortex repository:

1. Make sure the checkout is the correct repo and inspect the current branch/status before changing anything.
2. Pull the latest `main` and read this file.
3. Create a task branch, for example `backend/auth-foundation`.
4. Use the OpenCode task prompt below.
5. Commit and push the branch, then open a PR. Include tests and update the relevant issue.

Suggested commands:

```bash
git status
git switch main
git pull --ff-only origin main
git switch -c backend/<task-name>
```

If there are uncommitted local changes, do not discard them; inspect and preserve them before switching branches.

## OpenCode task prompt

You are the Cortex backend/infrastructure owner. Read `CORTEX_COORDINATION.md` first and follow its ownership boundaries. Inspect the existing code before editing. Do not redesign the frontend or modify the portfolio. Start by proposing the data model and API contract for authentication, workspace isolation, agent settings, conversations, and knowledge sources. Record the contract in a focused PR or issue before building dependent frontend endpoints. Implement only the backend scope assigned to you, use secure server-side secrets, add tests, and report exact test commands/results. Do not claim integrations work unless they are connected and verified. Do not implement live WhatsApp message delivery until authentication, persistence, authorization, webhook verification, and safeguards are ready.

## Current shared status

- Product: standalone Cortex app; portfolio untouched.
- Frontend API transport: draft PR #1, `frontend/api-client`; review alongside the agreed API contract.
- Backend foundation: not yet confirmed in this coordination document.
- API contract: pending OpenCode proposal and joint agreement.
- WhatsApp: UI/setup direction exists; provider integration is not considered live until verified.
- Deployment: not yet confirmed.

## Update log

- 2026-12-17: Established frontend/backend ownership, GitHub PR workflow, API-contract gate, and safe implementation order.
