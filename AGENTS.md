# Agent Guide

Instructions for Pi, Muse, and other automated coding agents working in Nyra.

## Product Direction

Nyra is a Telegram-first AI assistant on Cloudflare Workers, maintained by MHDLabs.

**Keep it simple.** Prefer the smallest complete change. Avoid speculative abstractions, unnecessary dependencies, duplicate systems, and unrelated refactors.

Read [docs/PRODUCT-SCOPE.md](docs/PRODUCT-SCOPE.md) and [docs/TARGET-ARCHITECTURE-PLAN.md](docs/TARGET-ARCHITECTURE-PLAN.md) before product work.

## Product Boundaries

- Telegram is the primary user interface. Do not add or restore a Telegram Mini App.
- The standalone web panel at `/admin-panel` remains, but its approved scope is conversation reading and outbound messaging/broadcast only.
- AI is exactly one provider (Groq) and one fixed model (Qwen3.8 27B, `qwen/qwen3.8-27b` after live ID verification).
- The only AI-specific Worker secret is `GROQ_API_KEYS`, containing one or more Groq keys. This does not replace required Telegram, webhook, panel-authentication, or other application secrets.
- Use a Durable Object for shared Groq key selection/cooldowns and per-conversation ordering/turn ownership.
- Ordinary short messages use a fast path. Queue only long-running tool continuations, heavy processing, and other explicitly asynchronous jobs.
- All AI paths (chat, personal/group memory, summaries, and tool follow-up) use the same fixed Groq model.
- Personal memory is private per user. Group memory is shared per group and manageable only by verified Telegram administrators of that group.
- The web panel may read private/group conversations and send new messages or broadcasts. It must not expose memory, preferences, settings, model/provider configuration, or historical message editing/deletion.
- Preserve conversations, memories, groups, broadcasts, and operational data.
- Do not reintroduce retired reminders, voice transcription, text-to-speech, schedules, proactive check-ins, or Mini App features.

## Important Paths

| Path | Role |
| --- | --- |
| `src/` | Cloudflare Worker application |
| `src/admin-panel/` | Web admin API; target scope is conversations and outbound messaging only |
| `public/admin-panel/` | Web admin static assets |
| `src/db/` | D1 repositories and forward-only migrations |
| `src/providers/` | Target: one Groq adapter; remove obsolete provider registry only after audit |
| `test/` | Node test suites |
| `docs/PRODUCT-SCOPE.md` | Authoritative product contract |
| `docs/TARGET-ARCHITECTURE-PLAN.md` | Detailed target architecture and implementation gates |
| `docs/IMPLEMENTATION-CHECKLIST.md` | Execution checklist |

## Development and Git Workflow

- Node.js 22. Check `package.json` before using unfamiliar scripts.
- Work from the latest `main` on one focused branch and use a pull request.
- Never push directly to `main`, force-push, or rewrite published history.
- Keep all repository documentation, issues, pull requests, and commit messages in English. Do not add a separate Persian README.
- Do not add dependencies without a demonstrated need.
- Do not weaken or delete tests to make CI pass.
- Production deployment must be gated by successful CI verification of the exact commit.
- Do not manually deploy or mutate production resources unless explicitly authorized.

## Data and Migrations

- Preserve chats, message history, personal/group memories, user identities, groups, broadcast history, recipient eligibility, and admin records.
- Use forward-only, versioned migrations. Never edit historical migration definitions.
- Never reset D1, wipe production data, or change production secrets as a shortcut.
- Audit existing data and migration state before removing the old model catalog or provider credentials.
- Never log, return, or commit API keys or other secrets.
- Durable Object storage is for coordination/leases; D1 remains the durable application data store unless an explicit reviewed architecture change says otherwise.

## Security and Testing

- Validate untrusted Telegram updates and HTTP input at boundaries.
- Use parameterized D1 statements and existing redaction helpers.
- Verify Telegram group-admin rights live for every sensitive group-memory operation.
- Keep personal memory inaccessible to group admins and web-panel operators.
- Validate tool arguments, authorization, network destinations, redirects, and bounded outputs.
- Make Queue consumers idempotent; Queue delivery is at-least-once.
- Use a persistent Telegram Outbox and explicitly handle ambiguous send outcomes; do not claim exactly-once Telegram delivery.
- Add focused regression tests for changed behavior.
- CI is the source of automated verification: typechecks, full tests, and Wrangler dry-run must pass in GitHub Actions before merge.
- Real Telegram end-to-end acceptance tests are performed by the maintainer; agents must not claim them complete without evidence from the maintainer.
