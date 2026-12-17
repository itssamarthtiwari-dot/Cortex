# Cortex Backend API Contract (v1)

This is the interface between the frontend (ChatGPT workstream) and the
backend. It is implemented under `src/app/api/**`; the automated tests in
`tests/` exercise every route listed here.

- Base URL: same origin as the app (e.g. `http://localhost:3000`).
- All request/response bodies are JSON unless noted. Send
  `Content-Type: application/json` on every JSON `POST/PATCH/PUT`.
- All responses include `Cache-Control: no-store`.
- Authentication uses an `HttpOnly` cookie named `cortex_session` set by
  `/api/auth/register` and `/api/auth/login`. The browser must send it
  automatically (`fetch(..., { credentials: "same-origin" })`); JavaScript
  never sees the token.
- **Do not** store tokens in `localStorage`. There are no bearer tokens.
- Dates are ISO-8601 strings (UTC). IDs are opaque prefixed strings; never
  parse them.

## 1. Errors

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Request validation failed.",
    "details": [{ "path": "email", "message": "Invalid email address" }]
  }
}
```

`details` is optional. Codes by HTTP status:

| Status | Codes |
| --- | --- |
| 400 | `VALIDATION_ERROR`, `INVALID_JSON`, `URL_NOT_ALLOWED` |
| 401 | `UNAUTHENTICATED`, `INVALID_CREDENTIALS`, `SIGNATURE_INVALID` |
| 403 | `FORBIDDEN`, `CSRF_ORIGIN_MISMATCH`, `LAST_OWNER` |
| 404 | `NOT_FOUND` (also returned when the workspace exists but the caller is not a member) |
| 405 | `METHOD_NOT_ALLOWED` |
| 409 | `EMAIL_TAKEN`, `WHATSAPP_NOT_CONNECTED`, `PHONE_NUMBER_ALREADY_CONNECTED`, `AGENT_NOT_CONFIGURED`, `WORKSPACE_LIMIT_REACHED`, `ALREADY_MEMBER` |
| 413 | `PAYLOAD_TOO_LARGE` |
| 415 | `UNSUPPORTED_MEDIA_TYPE` |
| 422 | `KNOWLEDGE_FETCH_FAILED`, `KNOWLEDGE_UNSUPPORTED_CONTENT`, `FILE_EXTRACTION_FAILED` |
| 429 | `RATE_LIMITED` (`details.retryAfterSeconds`) |
| 500 | `INTERNAL_ERROR` |
| 502 | `AI_PROVIDER_ERROR`, `WHATSAPP_SEND_FAILED`, `META_CONNECT_FAILED` |
| 503 | `AI_NOT_CONFIGURED`, `META_NOT_CONFIGURED`, `ENCRYPTION_NOT_CONFIGURED`, `WEBHOOK_NOT_CONFIGURED`, `CRON_NOT_CONFIGURED` |

## 2. Roles and permissions

Every workspace route below is nested under
`/api/workspaces/:workspaceId`. The caller must be a member of that workspace
(roles: `owner`, `admin`, `member`).

| Action | member | admin | owner |
| --- | --- | --- | --- |
| Read workspace, agent, conversations, messages, knowledge, WhatsApp status, analytics, usage | ✅ | ✅ | ✅ |
| Reply to conversations, mark read, change conversation status/AI takeover | ✅ | ✅ | ✅ |
| Update workspace name | ❌ | ✅ | ✅ |
| Manage agent configuration / test AI reply | ❌ | ✅ | ✅ |
| Create / delete / re-ingest knowledge sources | ❌ | ✅ | ✅ |
| Connect / disconnect WhatsApp | ❌ | ✅ | ✅ |
| List members | ✅ | ✅ | ✅ |
| Add / remove members, change roles (only owner may grant/revoke `owner`) | ❌ | ✅ | ✅ |
| Delete workspace | ❌ | ❌ | ✅ |

`403 FORBIDDEN` for insufficient role.

## 3. Shared object shapes

```ts
type User = { id: string; name: string; email: string; createdAt: string };

type Workspace = {
  id: string;
  name: string;
  plan: "free";
  role: "owner" | "admin" | "member"; // caller's role
  createdAt: string;
  updatedAt: string;
};

type SetupStepKey = "agentConfigured" | "knowledgeReady" | "whatsappConnected" | "agentEnabled";

type WorkspaceDetail = {
  workspace: Workspace;
  setup: {
    steps: { key: SetupStepKey; completed: boolean }[];
    completedSteps: number;
    totalSteps: 4;
  };
  counts: { knowledgeSources: number; conversations: number };
};
```

`agentConfigured` becomes true the first time the agent configuration is
edited through the API. `knowledgeReady` = at least one `ready` source.
`whatsappConnected` = a stored WhatsApp connection exists. `agentEnabled` =
`agent.enabled`.

```ts
type AgentTone =
  | "friendly_professional"
  | "warm_conversational"
  | "clear_concise"
  | "formal_informative";

type AgentConfig = {
  workspaceId: string;
  name: string;
  tone: AgentTone;
  toneLabel: string;            // "Friendly & professional", …
  instructions: string;
  enabled: boolean;
  handoffEnabled: boolean;
  handoffKeywords: string[];
  customizedAt: string | null;  // null until first edited
  updatedAt: string;
};

type Contact = { id: string; waId: string; name: string | null };

type MessageStatus =
  | "received"   // inbound only
  | "queued"     // outbound row created, send not yet attempted
  | "sending"    // send in progress (human reply)
  | "sent"       // accepted by WhatsApp Cloud API (has providerMessageId)
  | "delivered"  // confirmed by Meta webhook
  | "read"       // confirmed by Meta webhook
  | "failed";

type Message = {
  id: string;
  conversationId: string;
  direction: "inbound" | "outbound";
  role: "customer" | "assistant" | "human";
  body: string;
  status: MessageStatus;
  providerMessageId: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  aiGenerated: boolean;
  createdAt: string;
  updatedAt: string;
};

type ConversationStatus = "open" | "needs_human" | "resolved";

type HandoffReason =
  | "handoff_keyword"
  | "ai_not_configured"
  | "ai_error"
  | "whatsapp_unavailable"
  | "whatsapp_send_failed"
  | "unsupported_message"
  | null;

type ConversationSummary = {
  id: string;
  contact: Contact;
  status: ConversationStatus;
  aiEnabled: boolean;           // false = human takeover / AI paused for this chat
  handoffReason: HandoffReason;
  lastMessagePreview: string | null;
  lastMessageAt: string | null;
  unreadCount: number;
  createdAt: string;
  updatedAt: string;
};

type ConversationDetail = ConversationSummary & { messages: Message[] };

type KnowledgeSourceType = "text" | "faq" | "url" | "file";
type KnowledgeSourceStatus = "pending" | "processing" | "ready" | "failed";

type KnowledgeSource = {
  id: string;
  type: KnowledgeSourceType;
  title: string;
  sourceUrl: string | null;
  originalFilename: string | null;
  mimeType: string | null;
  status: KnowledgeSourceStatus;
  errorMessage: string | null;
  chunkCount: number;
  contentPreview: string;       // first ~200 chars of extracted text
  createdAt: string;
  updatedAt: string;
};
```

`KnowledgeSource` never includes the full stored text.

## 4. Authentication

### `POST /api/auth/register` — public

Request:
```json
{ "name": "Samarth Tiwari", "email": "sam@example.com", "password": "at-least-8-chars", "workspaceName": "Sam's workspace" }
```
`workspaceName` is optional (defaults to `"<name>'s workspace"`). Validation:
name 1–80 chars, valid email ≤254, password 8–128 chars.

Response `201` + `Set-Cookie: cortex_session=…`:
```json
{ "user": {…}, "workspaces": [ {…} ] }
```
Errors: `400 VALIDATION_ERROR`, `409 EMAIL_TAKEN`, `429 RATE_LIMITED`.
Side effects: creates the user, a default workspace with the caller as
`owner`, and the default agent configuration.

### `POST /api/auth/login` — public

Request: `{ "email": "sam@example.com", "password": "…" }`

Response `200` + session cookie: `{ "user": {…}, "workspaces": [ {…} ] }`

Errors: `400 VALIDATION_ERROR`, `401 INVALID_CREDENTIALS` (same message for
unknown email and wrong password), `429 RATE_LIMITED`.

### `POST /api/auth/logout` — public

Response `204`, clears the cookie and deletes the server-side session.

### `GET /api/auth/session` — public

Always `200`:
```json
{ "authenticated": true, "user": {…}, "workspaces": [ {…} ] }
```
or
```json
{ "authenticated": false, "user": null, "workspaces": [] }
```

### `GET /api/me` — authenticated

Response `200`: `{ "user": {…}, "workspaces": [ {…} ] }`.
Errors: `401 UNAUTHENTICATED`.

### `PATCH /api/me` — authenticated

Request: `{ "name"?: string, "currentPassword"?: string, "newPassword"?: string }`
(`currentPassword` + `newPassword` must be sent together; 8–128 chars.)
Response `200`: `{ "user": {…} }`.
Errors: `400 VALIDATION_ERROR`, `401 INVALID_CREDENTIALS` (wrong current
password), `401 UNAUTHENTICATED`.

## 5. Workspaces & members

### `GET /api/workspaces` — authenticated
`200 { "workspaces": Workspace[] }` (caller's workspaces only).

### `POST /api/workspaces` — authenticated
Request `{ "name": "Acme Support" }` (1–80 chars).
`201 { "workspace": Workspace }` (caller is `owner`).
Errors: `400 VALIDATION_ERROR`, `409 WORKSPACE_LIMIT_REACHED` (a user can
belong to at most 20 workspaces).

### `GET /api/workspaces/:workspaceId` — member
`200 { "workspace": Workspace, "setup": {…}, "counts": {…} }` (WorkspaceDetail).

### `PATCH /api/workspaces/:workspaceId` — admin
Request `{ "name": "New name" }` → `200 { "workspace": Workspace }`.

### `DELETE /api/workspaces/:workspaceId` — owner
`204`. Deletes the workspace and all workspace-scoped data. If the caller has
no other workspace afterwards, the frontend should create one or log out.

### `GET /api/workspaces/:workspaceId/members` — member
```json
{ "members": [ { "id": "wsm_…", "userId": "usr_…", "name": "…", "email": "…", "role": "owner", "createdAt": "…" } ] }
```

### `POST /api/workspaces/:workspaceId/members` — admin (only owner may grant `owner`)
Request `{ "email": "teammate@example.com", "role": "member" | "admin" | "owner" }`.
The person must already have a Cortex account (no email invites yet).
`201 { "member": {…} }`.
Errors: `404 USER_NOT_FOUND`, `409 ALREADY_MEMBER`, `403 FORBIDDEN`.

### `PATCH /api/workspaces/:workspaceId/members/:memberId` — admin
Request `{ "role": "admin" }`. `200 { "member": {…} }`.
Errors: `404 NOT_FOUND`, `403 FORBIDDEN`, `403 LAST_OWNER` (demoting the only
owner).

### `DELETE /api/workspaces/:workspaceId/members/:memberId` — admin
`204`. Errors: `404 NOT_FOUND`, `403 FORBIDDEN`, `403 LAST_OWNER`. A user may
remove themselves unless they are the last owner.

## 6. Agent configuration

### `GET /api/workspaces/:workspaceId/agent` — member
`200 { "agent": AgentConfig }`.

### `PATCH /api/workspaces/:workspaceId/agent` — admin
Request (at least one field):
```json
{
  "name": "Cortex Assistant",
  "tone": "friendly_professional",
  "instructions": "You are a helpful assistant…",
  "enabled": true,
  "handoffEnabled": true,
  "handoffKeywords": ["human", "agent", "refund"]
}
```
Limits: name 1–60, instructions 10–4000, ≤20 keywords (each 1–40 chars,
trimmed, deduplicated, case-insensitive matching).

`enabled: true` requires a connected WhatsApp channel, otherwise
`409 WHATSAPP_NOT_CONNECTED` ("Connect a WhatsApp Business number before
activating your agent.").

`200 { "agent": AgentConfig }`. First successful edit sets `customizedAt`.
Errors: `400 VALIDATION_ERROR`, `403 FORBIDDEN`, `409 WHATSAPP_NOT_CONNECTED`.

Note: sending a `PATCH` with an empty object is `400 VALIDATION_ERROR`.

### `POST /api/workspaces/:workspaceId/agent/test` — admin
Generates a real AI reply **without sending anything to WhatsApp** and without
creating a message row. Uses the saved agent configuration and workspace
knowledge (top 4 chunks).

Request `{ "message": "What are your opening hours?" }` (1–2000 chars).

`200`:
```json
{
  "reply": "…",
  "model": "gpt-4o-mini",
  "provider": "openai",
  "usage": { "promptTokens": 512, "completionTokens": 48, "totalTokens": 560 },
  "sources": [ { "sourceId": "ks_…", "sourceTitle": "Opening hours", "chunkIndex": 0 } ]
}
```
Errors: `503 AI_NOT_CONFIGURED`, `502 AI_PROVIDER_ERROR`, `429 RATE_LIMITED`.
AI usage is recorded in `/usage` (not in message analytics).

## 7. Conversations & messages

### `GET /api/workspaces/:workspaceId/conversations` — member

Query parameters:
- `status` = `open` | `needs_human` | `resolved` (optional)
- `search` = 1–100 chars, matches contact name, WhatsApp number, or last message preview
- `limit` = 1–50 (default 20)
- `offset` = integer ≥ 0 (default 0)

Response `200`:
```json
{
  "conversations": [ ConversationSummary ],
  "pagination": { "limit": 20, "offset": 0, "total": 3 }
}
```
Ordered by `lastMessageAt` descending (newest first).

### `GET /api/workspaces/:workspaceId/conversations/:conversationId` — member

`200`:
```json
{ "conversation": ConversationSummary, "contact": Contact, "messages": [ Message ] }
```
`messages` is the latest 100 messages in chronological order (oldest →
newest). Errors: `404 NOT_FOUND`.

### `PATCH /api/workspaces/:workspaceId/conversations/:conversationId` — member

Request (at least one):
```json
{ "status": "resolved", "aiEnabled": true }
```
- `status: "resolved"` marks the chat done. A new inbound message from the
  same contact starts a new conversation.
- `aiEnabled: false` pauses AI for this chat (human takeover).
- `aiEnabled: true` resumes AI for this chat. Requires a connected WhatsApp
  channel (`409 WHATSAPP_NOT_CONNECTED`) and an enabled workspace agent
  (`409 AGENT_NOT_CONFIGURED`). On success it clears `handoffReason`.

`200 { "conversation": ConversationSummary }`. Does not auto-reply to past
messages.

### `POST /api/workspaces/:workspaceId/conversations/:conversationId/read` — member

Sets `unreadCount` to 0. `200 { "conversation": ConversationSummary }`.

### `GET /api/workspaces/:workspaceId/conversations/:conversationId/messages` — member

Query: `limit` 1–100 (default 50), `before` = message id cursor (optional;
returns messages created before that message). Response:
```json
{ "messages": [ Message ] }
```
Chronological order. `404 NOT_FOUND` if the conversation or `before` id is not
in this workspace.

### `POST /api/workspaces/:workspaceId/conversations/:conversationId/messages` — member

Sends a **human** WhatsApp reply to the contact.

Request `{ "body": "Hi, Samarth here — happy to help." }` (1–4096 chars after
trim).

Side effects: creates an outbound message (`role: "human"`), calls the
WhatsApp Cloud API, updates the row to `sent` (with `providerMessageId`) or
`failed`, and pauses AI for the conversation (`aiEnabled: false`).

Response `201 { "message": Message }` (status `sent`).

Errors:
- `409 WHATSAPP_NOT_CONNECTED` — nothing was sent or stored.
- `502 WHATSAPP_SEND_FAILED` — the Graph API rejected the send;
  `error.details.messageId` identifies the stored `failed` message row so the
  UI can show it. `error.message` is the provider's safe error message.
- `429 RATE_LIMITED`.

## 8. Knowledge base

### `GET /api/workspaces/:workspaceId/knowledge` — member

`200 { "sources": KnowledgeSource[] }` (newest first).

### `POST /api/workspaces/:workspaceId/knowledge` — admin

Create a text, FAQ, or URL source. Processing is synchronous: the returned
source is already `ready`, or `failed` with `errorMessage` if indexing failed.

Request variants:
```json
{ "type": "text", "title": "Refund policy", "content": "Refunds are issued within 7 days…" }
```
```json
{ "type": "faq", "title": "Common questions", "faqs": [ { "question": "Do you ship internationally?", "answer": "Yes, to 30 countries." } ] }
```
```json
{ "type": "url", "url": "https://example.com/pricing", "title": "Pricing page" }
```
Limits: title 1–120 (`text`/`faq`; optional for `url`, derived from the page
title or hostname), content 1–100,000 chars, 1–100 FAQs (question 1–300,
answer 1–5,000), URL must be public `http(s)`.

Responses: `201 { "source": KnowledgeSource }`.

Errors: `400 VALIDATION_ERROR` / `400 URL_NOT_ALLOWED` (private/local URL),
`413 PAYLOAD_TOO_LARGE`, `422 KNOWLEDGE_FETCH_FAILED` (DNS/timeout/non-2xx),
`422 KNOWLEDGE_UNSUPPORTED_CONTENT` (not HTML/plain text or empty),
`429 RATE_LIMITED`. When an error is returned, no source row is kept.

### `POST /api/workspaces/:workspaceId/knowledge/file` — admin (multipart/form-data)

Form fields: `file` (required) and optional `title`.
Accepted extensions: `.txt`, `.md`, `.markdown`, `.csv`, `.json`, `.pdf`,
`.docx`. Max 5 MB. Anything else → `415 UNSUPPORTED_MEDIA_TYPE`;
extraction failure or empty text → `422 FILE_EXTRACTION_FAILED`.

`201 { "source": KnowledgeSource }`.

### `GET /api/workspaces/:workspaceId/knowledge/:sourceId` — member

`200`:
```json
{ "source": KnowledgeSource, "chunks": [ { "index": 0, "content": "…", "charCount": 780 } ] }
```
Chunks are returned in order (max 200). `404 NOT_FOUND` otherwise.

### `DELETE /api/workspaces/:workspaceId/knowledge/:sourceId` — admin

`204` (also deletes chunks). `404 NOT_FOUND`.

### `POST /api/workspaces/:workspaceId/knowledge/:sourceId/reingest` — admin

Re-processes an existing source. For `url` sources the page is fetched again;
other types are re-chunked from stored text. `200 { "source": KnowledgeSource }`.
Errors: `404 NOT_FOUND`, `400 URL_NOT_ALLOWED`, `422 KNOWLEDGE_FETCH_FAILED`.

### `POST /api/workspaces/:workspaceId/knowledge/search` — member

Debug retrieval (also usable to preview what the agent will ground on).

Request `{ "query": "refund window", "limit": 5 }` (query 1–500 chars, limit
1–20 default 5).

`200`:
```json
{
  "results": [
    { "sourceId": "ks_…", "sourceTitle": "Refund policy", "chunkIndex": 0, "content": "…", "score": 2.41 }
  ]
}
```
Only `ready` sources are searched; results are scoped to the workspace.

## 9. WhatsApp connection

### `GET /api/workspaces/:workspaceId/whatsapp` — member

```json
{
  "platform": {
    "configured": false,
    "embeddedSignupReady": false,
    "webhookVerificationReady": false,
    "missing": ["META_APP_ID", "META_APP_SECRET", "META_CONFIG_ID", "WHATSAPP_VERIFY_TOKEN", "ENCRYPTION_KEY"],
    "appId": null,
    "configId": null,
    "apiVersion": "v23.0"
  },
  "connection": null
}
```
- `configured`: all of the above are present on the server.
- `embeddedSignupReady`: `META_APP_ID`, `META_APP_SECRET`, `META_CONFIG_ID`,
  `ENCRYPTION_KEY` present — the frontend may launch Meta Embedded Signup.
- `webhookVerificationReady`: `WHATSAPP_VERIFY_TOKEN` and `META_APP_SECRET`
  present.
- `missing` lists **names only**, never values.
- `appId`/`configId` are public identifiers (safe for the browser).

When connected:
```json
{
  "connection": {
    "status": "connected",
    "displayPhoneNumber": "+91 98765 43210",
    "verifiedName": "Acme Support",
    "wabaId": "1234567890",
    "phoneNumberId": "9876543210",
    "connectedAt": "2026-12-17T10:00:00.000Z",
    "lastError": null
  }
}
```
The access token is **never** returned. `connection` is only non-null when a
real connection was stored by the backend.

### `POST /api/workspaces/:workspaceId/whatsapp/connect` — admin

Called by the frontend after Meta Embedded Signup returns a code and session
info. The backend exchanges the code, verifies the phone number belongs to the
WABA, subscribes the app to the WABA, and stores the encrypted token.

Request:
```json
{ "code": "…", "wabaId": "1234567890", "phoneNumberId": "9876543210" }
```
`200 { "platform": {…}, "connection": {…} }`.

Errors:
- `503 META_NOT_CONFIGURED` — server lacks `META_APP_ID` / `META_APP_SECRET`
  / `ENCRYPTION_KEY` (`error.details.missing` lists names).
- `502 META_CONNECT_FAILED` — Meta rejected the code exchange or the phone
  number/WABA could not be verified; nothing is stored.
- `409 PHONE_NUMBER_ALREADY_CONNECTED` — that WhatsApp number is already
  linked to another workspace.
- `400 VALIDATION_ERROR`.

### `POST /api/workspaces/:workspaceId/whatsapp/disconnect` — admin

Deletes the connection, pauses the agent (`enabled: false`), returns
`200 { "connection": null, "agentEnabled": false }`. `204`-style empty state
is represented by `connection: null`.

## 10. Webhook & internal endpoints

### `GET /api/webhooks/whatsapp` — public (Meta verification)

Query: `hub.mode=subscribe`, `hub.verify_token=<WHATSAPP_VERIFY_TOKEN>`,
`hub.challenge=<random>`. Returns `200` with the raw challenge text when the
token matches; `403 FORBIDDEN` on mismatch; `503 WEBHOOK_NOT_CONFIGURED` if the
server has no verify token.

### `POST /api/webhooks/whatsapp` — public (Meta callback)

Requires header `X-Hub-Signature-256: sha256=<hex hmac of raw body with
META_APP_SECRET>`. `503 WEBHOOK_NOT_CONFIGURED` if no app secret;
`401 SIGNATURE_INVALID` on mismatch.

Processing:
- Inbound text messages: upsert contact, append to the contact's latest
  non-resolved conversation (or open a new one), store the inbound message
  (deduplicated by Meta message id), increment `unreadCount`, enqueue and run
  the AI reply job.
- Inbound non-text messages: stored with body `[Unsupported message type: <type>]`
  and handed to a human; no AI reply.
- Delivery statuses (`sent`/`delivered`/`read`/`failed`): update the matching
  outbound message only when it belongs to the workspace that owns the
  `phone_number_id`. Status only moves forward (`sent → delivered → read`);
  `failed` is recorded with Meta's error.
- Unknown `phone_number_id`: logged in `webhook_events` as `ignored`, nothing
  else happens.

Response `200 { "received": true }`.

### `POST|GET /api/internal/jobs/run` — internal (cron)

Header `Authorization: Bearer <CRON_SECRET>` or `x-cron-secret: <CRON_SECRET>`.
No auth cookie. `503 CRON_NOT_CONFIGURED` if no secret is set; `401
UNAUTHENTICATED` on bad/missing secret.

Runs due queued jobs (scheduled jobs, and inbound-processing jobs that threw an
unexpected error and were re-queued with backoff). An AI provider error is not
left retryable: it hands the conversation to a human (`ai_error`) and the job
completes. Response `200`:
```json
{ "processed": 1, "succeeded": 1, "failed": 0 }
```
Optional query `limit` 1–50 (default 20).

### `GET /api/health` — public

```json
{
  "status": "ok",
  "database": "ok",
  "aiConfigured": false,
  "whatsapp": { "configured": false, "webhookVerificationReady": false, "embeddedSignupReady": false },
  "timestamp": "2026-12-17T10:00:00.000Z"
}
```
Never includes secret values.

## 11. Usage and analytics

### `GET /api/workspaces/:workspaceId/analytics?days=7` — member

`days`: integer 1–90 (default 7). Range is the last `days` calendar days in
UTC, ending now; `daily` has one entry per day in chronological order,
including zero days.

Response `200`:
```json
{
  "range": { "days": 7, "from": "2026-12-11T00:00:00.000Z", "to": "2026-12-17T12:00:00.000Z" },
  "totals": {
    "conversationsStarted": 0,
    "peopleReached": 0,
    "inboundMessages": 0,
    "aiRepliesSent": 0,
    "humanRepliesSent": 0,
    "outboundMessages": 0,
    "delivery": { "queued": 0, "sending": 0, "sent": 0, "delivered": 0, "read": 0, "failed": 0 }
  },
  "conversations": { "total": 0, "open": 0, "needsHuman": 0, "resolved": 0, "resolutionRate": null },
  "daily": [
    { "date": "2026-12-11", "conversationsStarted": 0, "inboundMessages": 0, "aiRepliesSent": 0, "humanRepliesSent": 0 }
  ]
}
```
- `peopleReached`: distinct contacts with at least one inbound message in range.
- `aiRepliesSent` / `humanRepliesSent`: outbound messages with status `sent`,
  `delivered`, or `read` in range (failed/queued are excluded).
- `outboundMessages` and `delivery`: all outbound messages created in range
  broken down by **current** stored status (delivery statuses come from Meta
  webhooks).
- `conversations` is a current all-workspace snapshot. `resolutionRate` =
  `resolved / total` (0–1, rounded to 4 decimals) or `null` when there are no
  conversations. The dashboard should show “—” for `null`, not 0%.

### `GET /api/workspaces/:workspaceId/usage?days=30` — member

`days`: integer 1–90 (default 30).

```json
{
  "period": { "days": 30, "from": "…", "to": "…" },
  "ai": {
    "requests": 0,
    "promptTokens": 0,
    "completionTokens": 0,
    "totalTokens": 0,
    "byDay": [ { "date": "2026-11-18", "requests": 0, "totalTokens": 0 } ],
    "byModel": [ { "provider": "openai", "model": "gpt-4o-mini", "requests": 0, "totalTokens": 0 } ]
  },
  "whatsapp": {
    "inboundMessages": 0,
    "outboundMessages": 0,
    "byStatus": { "queued": 0, "sending": 0, "sent": 0, "delivered": 0, "read": 0, "failed": 0 }
  }
}
```

## 12. Frontend integration notes

- **Session bootstrap**: call `GET /api/auth/session` on load. If
  `authenticated` is false, show the login/register screens. On success store
  `user`/`workspaces` in memory; send the selected workspace id in the URL
  paths.
- **Workspace selection**: `/api/me` and auth responses return all workspaces
  with roles. The sidebar's "Sam's workspace" should render the real
  workspace name and plan from this data.
- **Overview**: use `GET /api/workspaces/:id` for setup progress and
  `GET /api/workspaces/:id/analytics?days=7` for the stat cards. Show `—` where
  the API returns `null` (`resolutionRate`).
- **Agent page**: load/save via `GET`/`PATCH .../agent`. Map tone keys to
  labels. "Activate agent" sends `{ enabled: true }` and must surface
  `409 WHATSAPP_NOT_CONNECTED` as a real error message. The preview bubble
  can stay local, or call `POST .../agent/test` to show a real AI answer
  (label it as a test, not a WhatsApp message).
- **WhatsApp page**: call `GET .../whatsapp`. Only launch Embedded Signup when
  `platform.embeddedSignupReady` is true; otherwise show which server
  credentials are missing (the `missing` array) and keep the button disabled.
  After Meta's callback gives `code`, `wabaId`, `phoneNumberId`, POST them to
  `.../whatsapp/connect`.
- **Knowledge page**: `GET .../knowledge` for the list; modal actions call
  `POST .../knowledge` (text/faq/url) or `POST .../knowledge/file`
  (multipart). Use `status` and `errorMessage` to show failures honestly.
- **Conversations page**: list via `GET .../conversations`, open via
  `GET .../conversations/:id`, reply via `POST .../conversations/:id/messages`
  (show failures using `error.details.messageId`), take over/pause AI via
  `PATCH .../conversations/:id`.
- **No polling contract is required by the backend**; refresh on navigation or
  add polling of the list endpoints if desired.
- **Rate limiting**: on `429`, read `error.details.retryAfterSeconds`.
