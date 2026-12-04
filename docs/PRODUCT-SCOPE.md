# Nyra — Current Product Scope

**Owner:** MHDLabs  
**Status:** Approved target architecture, 2026-12-04  
**Principle:** Keep it simple.

This is the authoritative product contract. The detailed implementation plan and acceptance gates live in [TARGET-ARCHITECTURE-PLAN.md](TARGET-ARCHITECTURE-PLAN.md). The target is approved but must not be described as implemented until source changes and verification are complete.

## 1. Product shape

Nyra is a Telegram-first AI assistant on Cloudflare Workers. Telegram is the primary user interface. A separate web admin panel at `/admin-panel` is retained as a conversation inbox and outbound messaging console.

Runtime infrastructure may use Workers, D1, KV, Durable Objects, Queues, Telegram Bot API and static assets where each component has a clear responsibility.

## 2. Fixed AI architecture

- One provider: Groq.
- One model: Qwen3.8 27B.
- Fixed model ID: `qwen/qwen3.8-27b` (verify against Groq before implementation; never silently substitute another model).
- One AI-specific Worker secret: `GROQ_API_KEYS`, containing one or more Groq API keys.
- A Durable Object coordinates key selection, round-robin leases, cooldowns, temporary quarantine and concurrent access.
- Key failover stays within Groq and the same model. It is not model/provider fallback.
- Every AI path, including chat, memory, group summaries and tool follow-up, uses the same fixed Groq model.

Remove model catalog/selection, per-user and per-admin model preferences, provider registry, custom endpoints, Cloudflare Workers AI model paths, Gemini/GLM/Anthropic paths, cross-provider fallback, model routing, token rotation, BYOK, model-specific configuration and obsolete UI/API surfaces.

The AI-only configuration rule does not remove required application secrets such as Telegram credentials, webhook secrets, admin-panel authentication or encryption keys still needed by other data.

## 3. Conversations and execution

- Ordinary short messages and simple commands use a direct fast path; they are not queued merely because they arrived through the webhook.
- A per-conversation Durable Object coordinates message ordering, active turns, deduplication handoff and fast-to-async transitions.
- Different conversations execute concurrently.
- Only genuinely long or multi-step work (tool calls, web search/fetch, heavy file/media processing and bounded continuations) enters Cloudflare Queues.
- Queue consumers must be idempotent and preserve retry/DLQ behavior.
- A timeout must not allow the direct path and queued continuation to execute or deliver the same turn twice.
- D1 remains the durable application data store; Durable Objects coordinate state and concurrency.

## 4. Tools and Telegram delivery

Use one validated internal tool registry and one Groq adapter. Validate tool schemas and permissions, treat tool output as untrusted, and bound execution time, loop count and payload sizes.

All Telegram send, edit, reply, progress and retry behavior goes through one Messenger/Outbox layer. Ordinary answers are sent directly. Long tasks may use one progress message edited through completion. Handle Telegram rate limits, parse errors, text splitting, permanent recipient failures and ambiguous network outcomes. Do not claim exactly-once Telegram delivery.

## 5. Memory

### Personal memory
- Isolated per Telegram user.
- Accessible only to that user and authorized assistant runtime.
- Never exposed to group administrators or the web admin panel.

### Group memory
- Isolated per Telegram group.
- Shared facts, decisions, group rules and durable group context.
- Verified Telegram administrators of that group can view, add, edit and delete individual entries, or clear the complete group memory.
- Group-memory administration occurs through a private Telegram bot flow, not the web admin panel.
- Verify group-admin status for every sensitive action.
- Full clear requires explicit confirmation and invalidates summaries, caches and queued memory updates.
- A manager of one group cannot access another group's memory without independent authorization.

## 6. External web admin panel

The panel is limited to conversations and outbound messaging.

Allowed:
- Read-only private conversation history, separately categorized from group conversations.
- Read-only group conversation history, separately categorized from private conversations.
- Search, filter and paginate conversation history.
- Send a new message to one selected private chat or one selected group.
- Broadcast to selected private users, selected groups, all eligible private users, all eligible groups, or all eligible recipients.
- Preview recipient counts, confirm campaigns and inspect delivery outcomes.

Forbidden:
- Personal/group memory access.
- User preferences, profile or group settings management.
- Model/provider/API-key configuration.
- Editing or deleting historical messages.
- Unrelated maintenance, user-management or configuration surfaces unless separately approved.

Forbidden capabilities must be removed or denied at the API boundary, not merely hidden in the UI. Sending a new message is allowed; stored history remains read-only.

### Broadcast eligibility
- Private user: has started the bot, is registered, and is not known to have blocked the bot or been suppressed.
- Group: registered, bot is still a member and can send messages; kicked, banned or inaccessible groups are excluded.
- Global broadcast: union of eligible private users and groups.
- Snapshot recipients at campaign confirmation, show private/group/total counts, require explicit confirmation, use Queue delivery, obey Telegram rate limits and record sent/failed/skipped/blocked results.
- Telegram does not provide a reliable preflight query for every user's block state; delivery failures update eligibility.

## 7. Preserve and retire

Preserve Telegram private/group chat, bilingual behavior, useful context and memory, supported media/file handling, secure tools, admin authorization, broadcast, webhook validation, durable deduplication, D1 data and operational recovery.

Do not reintroduce the Telegram Mini App, reminders, scheduled reminders, STT/TTS, proactive check-ins or unrelated automation.

Remove obsolete runtime code and data only after source audit and migration tests. Historical migration files are immutable.

## 8. Security, data and release boundaries

- Preserve user, group, conversation, memory, broadcast and operational data.
- Use forward-only migrations; never reset production D1 or edit historical migrations.
- Keep secrets out of Git, logs, queue payloads and client responses.
- Keep webhook validation, admin authorization, same-origin protections, parameterized SQL and secret redaction.
- Resolve or explicitly mitigate DNS-rebinding/SSRF risks; documentation alone is not a security fix.
- Do not mutate production data, change production secrets or deploy without explicit authorization.
- CI, full tests and Wrangler dry-run must verify the exact candidate commit.
- Real Telegram end-to-end acceptance is performed by the maintainer and must not be claimed by an automated coding agent.

## 9. Documentation and acceptance

See [TARGET-ARCHITECTURE-PLAN.md](TARGET-ARCHITECTURE-PLAN.md) for phase gates, migration policy, failure handling and the full acceptance checklist. Keep source, configuration, tests, agent instructions and documentation aligned.