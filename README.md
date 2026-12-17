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

The repository contains the first responsive dashboard and product shell. It is an interface preview; authentication, persistence, file processing, AI inference, and Meta messaging are not yet connected. UI actions that depend on those services are clearly marked as previews rather than pretending to be live.

## Local development

Requires Node.js 20+.

```bash
npm install
npm run dev
```

Open http://localhost:3000.

## Production integrations to configure

1. Authentication provider (email / Google OAuth).
2. Database and tenant-aware authorization.
3. Private object storage and document-processing pipeline.
4. Embeddings / retrieval service and an AI model provider.
5. Meta app, WhatsApp Cloud API, webhook verification, and embedded signup.
6. Queue/retry handling, rate limits, observability, and human handoff.

Never commit provider secrets. Use deployment environment variables and keep Meta access tokens server-side. Verify Meta webhook signatures and enforce workspace ownership for every read/write operation.
