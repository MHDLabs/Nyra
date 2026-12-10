# Nyra Constitution

**MHDLabs principle: Keep it simple.**

This constitution defines the approved product and engineering direction for Nyra.

**Status:** Approved project direction  
**Version:** 3.0.1  
**Ratified:** 2026-11-18  
**Last Amended:** 2026-12-10

## Core Principles

### I. Simplicity Over Feature Count

Prefer the smallest design that fully solves the problem. Avoid speculative abstractions, duplicate systems, unnecessary dependencies and features without a clear user need.

### II. Telegram-First Product, Narrow Admin Surface

Telegram is the primary user interface. Do not add or restore a Telegram Mini App.

The standalone web panel at `/admin-panel` remains, but its scope is intentionally narrow: read private/group conversations and send new messages or broadcasts. It is not a user-settings, memory, model or system-configuration console.

### III. One Fixed AI Provider and Model

Nyra uses exactly one AI provider and one model:

- Provider: Groq.
- Model: Qwen3.8 27B.
- Fixed model ID: `qwen/qwen3.8-27b`, subject to live verification against Groq before implementation.
- AI-specific configuration: one Worker secret, `GROQ_API_KEYS`, containing one or more keys.

A Durable Object coordinates key leases, round-robin selection, cooldowns and key health. Key failover stays within Groq and the same model. It must never silently switch models or providers.

Remove model catalogs, model selection, provider registries, custom endpoints, Cloudflare Workers AI model paths, Gemini/GLM/Anthropic paths, cross-provider fallback, routing, token rotation, BYOK and model-specific preferences.

The single AI-secret rule does not remove required application secrets such as Telegram credentials, webhook secrets, panel authentication or encryption secrets still required by retained data.

### IV. Fast Conversations, Selective Asynchrony

Ordinary short messages use a direct fast path and do not enter Cloudflare Queue by default.

Per-conversation Durable Objects coordinate ordering and turn ownership. Different conversations progress concurrently. Queue only long-running tool continuations, heavy file/media processing and other explicitly bounded multi-step work.

Queue consumers must be idempotent and preserve retry/DLQ behavior. A fast-path timeout must not race a queued continuation into duplicate execution or delivery.

### V. One Tool and Telegram Delivery Layer

Use one validated internal tool registry and one Groq adapter. Validate tool schemas, authorization, network access, timeouts and output budgets.

Centralize Telegram send/edit/reply/progress behavior in a Messenger and persistent Outbox. Handle rate limits and ambiguous delivery outcomes. Do not claim exactly-once Telegram delivery where the Bot API does not provide an idempotency key.

### VI. Isolated Personal and Group Memory

Personal memory is private and isolated per user. Neither group administrators nor web-panel operators can inspect it.

Group memory is shared and isolated per group. Only users whose Telegram administrator status is verified for that specific group may view, add, edit, delete entries or clear the complete group memory. Full clear requires explicit confirmation and invalidates derived summaries, caches and pending memory jobs.

Group memory management belongs in a private Telegram bot flow, not the external web panel. Authorization must be checked for every sensitive action.

### VII. Read-Only Conversation History, Controlled Outbound Messaging

The web panel may:
- Read private conversations, separately categorized from groups.
- Read group conversations, separately categorized from private chats.
- Search, filter and paginate history.
- Send a new message to one selected user or group.
- Broadcast to selected or all eligible private users/groups.

The panel may not read or modify personal/group memory, preferences, profiles, group settings, model/provider settings, or edit/delete historical messages. Enforce these boundaries in server-side APIs, not just UI visibility.

Broadcasts require an audience snapshot, preview, explicit confirmation, rate-limited Queue delivery and persistent outcomes.

### VIII. Preserve User Data and Migrate Forward

Preserve conversations, user identities, memories, groups, broadcasts, recipient eligibility, admin records and operational history.

Use forward-only, versioned migrations. Historical migration files are immutable. Never reset production D1 or perform destructive production operations during implementation.

### IX. Secure by Default

Keep secrets in Cloudflare Worker secrets or private configuration. Never expose API keys through Telegram, web UI, logs, queue payloads or API responses.

Validate Telegram and HTTP input, preserve webhook authentication, admin authorization, same-origin protections, parameterized SQL and secret redaction. Resolve or explicitly mitigate DNS-rebinding/SSRF risks; documentation alone is not a fix.

### X. Verify Before Merge and Deploy

Every behavior change requires focused regression tests. Migrations require tests proving retained user data survives.

GitHub Actions must verify the exact commit before production deployment. Pull requests and feature branches must never deploy production. Never bypass required checks.

Real Telegram end-to-end acceptance is performed by the maintainer. An agent must provide a manual test checklist and must not claim Telegram acceptance without maintainer evidence.

### XI. Maintain Accurate Documentation

Source code, configuration, migrations and tests define actual behavior. Keep product scope, agent instructions, this constitution, READMEs and configuration docs aligned.

Historical documents must clearly identify historical decisions and must not present obsolete architecture as current policy.

## Development Workflow

- Read `docs/PRODUCT-SCOPE.md` and `docs/TARGET-ARCHITECTURE-PLAN.md` before implementation.
- Use one coherent branch and pull request.
- Branch from latest `main`; do not push directly to `main`.
- Never force-push or rewrite published history.
- Production deployment occurs only through the verification-gated GitHub Actions workflow.
- Keep all repository documentation, code comments, issues, pull requests, and commit messages in English. Do not maintain a separate Persian README or duplicate translated documentation.
- Prefer existing utilities and patterns. Add dependencies only when a clear need is demonstrated.

## Governance

Version 3.0.0 is a major amendment because it replaces the previous model-catalog/multi-provider product contract with a single fixed Groq model, introduces Durable Object coordination and selective queues, and narrows web-admin and memory access boundaries.

Future amendments must update the version, rationale and amendment date. Product scope and architecture changes must be reflected in this constitution and current product documentation.