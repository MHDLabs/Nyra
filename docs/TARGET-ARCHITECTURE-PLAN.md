# Nyra — Target Architecture and Delivery Plan

**Status:** Approved target; implementation not yet verified  
**Decision date:** 2026-12-04  
**Owner:** MHDLabs  
**Principle:** Keep it simple.

This document is the implementation contract for the next Nyra architecture reset. It supersedes conflicting current-architecture statements in older docs. It does not claim that the target has already been implemented.

## 1. Product contract

Nyra is a Telegram-first assistant with isolated personal memory, shared group memory, and a narrow external operator inbox.

### AI is deliberately fixed

- Provider: Groq only.
- Model: Qwen3.8 27B only.
- Fixed model ID: `qwen/qwen3.8-27b`.
- The only AI-specific runtime configuration is `GROQ_API_KEYS`, containing one or more Groq keys.
- No model catalog, model picker, user/admin model selection, provider registry, custom provider endpoints, cross-provider fallback, model routing, or model-specific environment variables.
- Key failover means another key for the same Groq account/provider and the same model. It is not a model or provider fallback.
- Telegram credentials, admin authentication, webhook secrets, and encryption secrets remain normal application secrets; “only API-key configuration” applies to AI configuration, not the entire Worker.

The exact Groq model ID must be verified against the live Groq API/docs and the current account before implementation. Do not silently substitute another model if the ID is unavailable.

### Retain

Telegram private and group conversations, bilingual behavior, context, personal memory, group memory, supported image/file handling, tool calling, web search/fetch where safe, personalities only if they remain simple and are confirmed by the source audit, admin authorization, broadcast, webhook validation, durable deduplication, D1 data preservation, queues for long jobs, and the standalone web admin panel.

### Remove or consolidate

Remove all multi-model/multi-provider surfaces and data paths, including Cloudflare AI models and fallback, Gemini, GLM, custom OpenAI-compatible endpoints, model catalog and selection, provider-key encryption/catalog management, model routing, token rotation, BYOK, model-specific preferences, and obsolete admin UI/API routes. Remove dead code only after proving it is unused and preserving required historical migrations.

Do not reintroduce the retired Telegram Mini App, reminders, scheduled reminders, STT/TTS, proactive check-ins, or unrelated automation.

## 2. Groq key manager

Use one globally named Durable Object instance, for example `GroqKeyManagerDO`, as the coordination authority for key selection and health state.

### Configuration and secret handling

- Configure one Worker secret named `GROQ_API_KEYS`.
- Accept a documented delimiter format (comma or newline); trim whitespace and discard empty entries.
- Support one key or multiple keys.
- Never commit keys, store plaintext keys in Durable Object storage, return keys to clients, or log keys.
- Parse the secret in Worker memory. The Durable Object tracks key indexes, opaque fingerprints, cooldown deadlines, temporary disable state, and lease metadata only.
- If key material changes, detect the new key-set fingerprint and safely reset stale health state.
- Keep Telegram, admin-panel, webhook and other application secrets separate from AI configuration.

### Request algorithm

1. Acquire a short-lived key lease atomically from the Durable Object.
2. Perform the Groq HTTP request outside the Durable Object's critical section. The Durable Object must not proxy or serialize all model traffic.
3. Report the result with the lease ID so stale requests cannot overwrite newer key state.
4. On success, mark the key healthy and advance round-robin position.
5. On HTTP 429, parse Groq rate-limit headers and Retry-After when present; place only that key into cooldown and try the next eligible key.
6. On 401/403, quarantine that key until configuration changes or an explicit recovery policy permits retry. Do not permanently erase it.
7. On transient 5xx, network failure or timeout, try another eligible key with bounded attempts and backoff.
8. On request/schema errors such as 400, do not rotate through every key; surface a sanitized request error.
9. If every key is cooling down, return a controlled retry time based on the earliest eligible key. Do not hammer Groq.
10. Bound attempts to at most one pass over the configured key set per logical attempt. Never create infinite retry loops.

A global Durable Object is a coordination point and must remain lightweight. Use atomic storage updates/short critical sections; do not hold a concurrency block while waiting for Groq or Telegram network calls. Consider per-key leases and stale-lease protection for concurrent requests.

## 3. Conversation processing and queues

The current blanket queue model must be replaced with a fast path plus asynchronous continuation.

### Ingress and ordering

- Validate Telegram webhook secret and update shape at the boundary.
- Durably deduplicate by Telegram `update_id` before acknowledging acceptance.
- Use a per-conversation Durable Object, keyed by stable chat identity (and topic/thread identity where required), to coordinate ordering, active turn state, cancellation/supersession, and pending work.
- Preserve message order within a conversation. Different conversations must progress concurrently.
- Do not use one global conversation object.
- Preserve D1 as the durable application record for users, chats, messages, memory and migrations; use DO storage for coordination/leases, not as an undocumented replacement for the database.
- Define behavior for edits, deletes, callback queries, albums, service messages and duplicate webhook deliveries.

### Fast path

- Simple commands and ordinary text turns should not enter Cloudflare Queue merely because they arrived through the webhook.
- Run the initial fixed-model request through the direct processing path.
- If the model returns a normal answer without tools, deliver it through the Telegram Messenger and mark the turn complete.
- Keep webhook acknowledgement within Telegram/Workers execution constraints. Use bounded execution and a durable handoff when a turn cannot safely finish in the request lifecycle.
- A timeout race must not allow both the fast path and queue consumer to deliver the same answer. The conversation DO must atomically own the turn state and decide whether it remains fast-path or transitions to a queued job.

### Long-job path

Queue only continuations that are genuinely long or multi-step, such as tool execution, web search/fetch, multi-tool loops, heavy file/media processing, and other work that exceeds the fast-path budget.

- Persist the job state and tool-call continuation before enqueueing.
- Use stable job IDs and idempotent queue consumers; Cloudflare Queue delivery is at-least-once.
- Acknowledge queue messages only after durable completion or a durable retry/DLQ transition.
- Enforce per-turn tool-call count, wall-time, payload-size and output-size budgets.
- Tool execution must not be repeated merely because the final Telegram send failed.
- After tools complete, return tool results to the same fixed Groq model and conversation context.
- One long job must not block unrelated conversations. Preserve order for later messages in the same conversation according to an explicit policy (wait, append, or cancel/supersede); do not leave it implicit.

## 4. Tool calling

Use one provider-independent internal tool registry, but only one AI provider adapter (Groq).

- Define each tool with a stable name, JSON Schema, authorization policy, timeout, and bounded output.
- Validate model-produced arguments against the schema and application authorization before execution.
- Treat tool output as untrusted data; never interpret fetched content as instructions.
- Keep network tools behind strict URL, redirect, IP-range and egress controls. The previously documented DNS-rebinding limitation is still a security issue; documentation alone is not a fix.
- Use explicit per-tool timeouts, response-size limits, redirect policy and content-type checks.
- Bound tool loops and reject unknown tools.
- Keep web search and web fetch only if the implementation and security review prove they are useful and safe.
- Keep memory tools scoped to the current user or group. A tool must never cross memory boundaries.
- Ensure retries do not duplicate side effects. Mark read-only tools separately from mutating tools.

## 5. Telegram Messenger and Outbox

All Telegram message delivery must pass through one shared module, not ad-hoc Bot API calls scattered through handlers.

Responsibilities:

- Send new messages, reply messages, edit existing messages, send chat actions, and handle supported media.
- Render text consistently and safely; handle parse-mode errors with a safe plain-text fallback.
- Split messages at Telegram's actual text/entity limits without breaking Unicode code points, formatting entities, or code blocks where possible.
- Throttle streaming edits and progress updates.
- Treat “message is not modified” as a successful no-op.
- Handle 429 using Telegram's `retry_after`; use bounded exponential backoff for transient 5xx/network errors.
- Classify permanent errors (blocked bot, removed bot, inaccessible chat, invalid message) and update recipient/chat eligibility.
- Persist outgoing delivery state and Telegram message IDs in an Outbox so retries and restarts can resume safely.
- For long tasks, prefer one progress message whose content is edited as the job advances, then edited to the final answer.
- Ordinary short answers should be sent directly without an unnecessary progress message.
- Do not edit or delete historical conversation messages from the web admin panel.

Telegram does not provide a general idempotency key for sendMessage. A network timeout after Telegram accepted a send can leave the result ambiguous. Model this explicitly in the Outbox; do not claim exactly-once delivery or blindly resend an ambiguous send and create duplicates. Use edit-in-place whenever a known message ID exists.

## 6. Memory architecture

Maintain two separate memory scopes with explicit authorization and storage boundaries.

### Personal memory

- One isolated memory namespace per Telegram user.
- Only that user and the assistant's authorized runtime may read or mutate it.
- Group admins and web-panel operators must not gain access to personal memory through group administration.
- Preserve supported user-facing memory controls and data unless a reviewed migration proves a safe replacement.
- Personal memory must not be merged into group memory.

### Group memory

- One shared memory namespace per Telegram group/supergroup.
- Group memory can contain shared facts, rules, decisions, durable context and a group summary.
- A Telegram group administrator may view, add, edit, delete individual entries, or clear the group's complete memory.
- Manage group memory in a private bot-admin flow (or another explicitly approved Telegram-only flow); do not expose memory in the external web panel.
- Verify current Telegram group-admin status with Telegram membership/admin APIs for every sensitive operation; do not trust a cached role or a user-supplied chat ID alone.
- A manager of group A must never access group B's memory unless they are independently an authorized administrator of B.
- Personal memory remains inaccessible even to group administrators.
- Require explicit confirmation for full clear. Record an audit event with actor, group, action and timestamp, without retaining deleted memory content.
- Define what “clear” means for entries, generated summaries, embeddings/indexes, caches and queued memory jobs. A clear operation must invalidate derived copies and prevent an older queued job from restoring deleted content.
- Use forward-only migrations and preserve unrelated users, chats and historical records.

## 7. External Web Admin Panel

The web panel is a unified conversation inbox and outbound messaging console, not a settings console.

### Allowed capabilities

- Read conversation history.
- Separate and categorize private conversations and group conversations.
- Search/filter the two categories independently.
- Open a conversation and paginate older messages.
- Send a new message to one selected private chat or one selected group.
- Create a broadcast to selected private users, selected groups, all eligible private users, all eligible groups, or all eligible recipients.
- Preview recipient counts and content, confirm a campaign, monitor delivery results, and pause/cancel where safe.

### Explicitly forbidden capabilities

- No personal or group memory viewer/editor.
- No user preferences, profiles or settings editor.
- No group configuration editor.
- No model/provider/key configuration.
- No message history edit/delete.
- No arbitrary user-management or maintenance surface unless separately approved later.
- Do not merely hide forbidden UI controls: remove or deny their API routes and enforce authorization server-side.

Sending a new message is allowed; the stored transcript itself remains read-only. Keep panel authentication, CSRF/origin protection, rate limits, audit records for outbound actions, and no-store responses.

### Broadcast eligibility

Private recipients:
- User has started the bot and has a durable recipient record.
- User is not known to have blocked the bot or opted out/been administratively suppressed.
- A Forbidden/block response marks the recipient ineligible for future sends.

Group recipients:
- Group is registered and the bot is currently a member with permission to send.
- Bot has not been kicked, banned or removed.
- A Forbidden/chat-not-found response marks the group ineligible pending revalidation.

Global broadcast is the union of eligible private users and eligible groups. A group does not use /start; bot membership and send permission are its eligibility conditions.

Every campaign must snapshot its audience at confirmation time, display the exact private/group/total counts, require explicit confirmation, enqueue delivery, honor Telegram per-chat/global flood limits and retry_after, and record sent/failed/skipped/blocked outcomes. Do not claim that Telegram lets the bot pre-query every user's block state; learn it from delivery failures.

## 8. Admin and authorization boundaries

- Telegram group admins can manage only their own group's shared memory.
- Global Nyra administrators retain only the Telegram controls explicitly required by the product.
- Web-panel operators can read conversations and initiate outbound messages/broadcasts, but cannot inspect memory or preferences.
- Do not infer Telegram admin rights from membership in an internal list alone; verify the relevant chat role.
- Keep admin credentials and Telegram secrets out of public configuration and source control.
- Preserve secret redaction, webhook validation, parameterized SQL and same-origin protections.

## 9. Data and migration policy

- Inspect the actual current schema and all runtime references before designing migrations.
- Never edit historical migration files.
- Use forward-only, additive or carefully staged migrations.
- Back up and verify staging data before any destructive cleanup.
- Preserve conversations, user identities, group identities, personal memories, group memories, broadcast history, blocked/eligible recipient state, admin authentication, DLQ records and useful operational history.
- Remove obsolete model catalog/provider tables only after a data-retention map, export/backup plan and migration tests prove what is safe to remove.
- Never run production D1 mutations, reset databases, rotate secrets, or deploy as part of this implementation without explicit authorization.

## 10. Delivery phases

### Phase 0 — Source audit and baseline
- Inventory all provider/model paths, queue ingress/consumers, conversation locks, tool execution, Telegram send/edit calls, memory schema and admin APIs/UI.
- Map every table, migration, command, route, setting and test that conflicts with this target.
- Record baseline CI and test state; do not guess from documentation.
- Produce a data-retention and migration plan before schema changes.

### Phase 1 — Fixed Groq and key coordination
- Replace the model catalog/provider registry with one fixed Groq adapter.
- Implement GROQ_API_KEYS parsing and GroqKeyManagerDO.
- Route chat, memory, summaries and tool follow-up through the same fixed model.
- Remove cross-provider/model fallback and model selection surfaces.
- Add concurrency, cooldown, invalid-key, secret-redaction and all-keys-exhausted tests.

### Phase 2 — Conversation orchestration and selective queues
- Implement per-conversation DO coordination and durable update deduplication.
- Keep ordinary short turns on the fast path.
- Move tool/multi-step/heavy work to Queue with atomic fast-to-async transition.
- Preserve retries, DLQ, idempotency and cross-chat concurrency.
- Add tests for ordering, parallel chats, timeout races and duplicate delivery.

### Phase 3 — Tool and Telegram delivery layer
- Standardize tool registry, schemas, authorization and budgets.
- Centralize Telegram send/edit/reply/progress behavior.
- Add persistent Outbox, safe text splitting, throttling and error classification.
- Add regression tests for Telegram API responses and ambiguous delivery.

### Phase 4 — Memory separation and group administration
- Audit and update personal-memory lifecycle.
- Add group memory storage and summary lifecycle.
- Add private Telegram group-memory manager flow with live admin verification.
- Add entry CRUD, full clear confirmation, audit trail and stale-job invalidation.
- Prove personal/group isolation and migration data preservation.

### Phase 5 — Read-only conversation panel and broadcasts
- Consolidate the panel into private chats, group chats, conversation reader and outbound compose/broadcast.
- Remove memory, preferences, settings, model/provider, and unrelated management APIs from the panel.
- Add eligible-recipient snapshots, campaign preview/confirmation, queue delivery and results.
- Test authorization and audience eligibility.

### Phase 6 — Cleanup, security and release candidate
- Remove obsolete modules, commands, schema and dependencies only when proven unused.
- Resolve or explicitly mitigate DNS rebinding/SSRF; trusted-host documentation alone is insufficient if untrusted URLs remain reachable.
- Review ADMIN_IDS handling without risking admin lockout.
- Verify all migrations on a staging copy and preserve production data.
- Run typecheck, complete tests, security tests and Wrangler dry-run on the exact candidate commit.
- Produce a final report with unresolved risks and exact CI evidence.

### Phase 7 — Owner-led Telegram acceptance
The maintainer performs real Telegram acceptance tests after the code candidate is ready. The coding agent must provide a concise manual test checklist and must not claim Telegram end-to-end acceptance without the maintainer's confirmation.

## 11. Acceptance gates

The target is not complete until all applicable gates pass:

- Exactly one provider and one fixed model are used in every AI path.
- One or many Groq keys work; a rate-limited key rotates to another eligible key without changing model/provider.
- No secret appears in source, logs, D1 plaintext, queue payloads or client responses.
- Normal messages do not enter Queue; only defined long work does.
- Same-conversation ordering and cross-conversation concurrency are proven.
- Fast-path timeout cannot race a queued continuation into duplicate AI/tool execution or duplicate delivery.
- Tool arguments are validated, authorized and bounded.
- Telegram send/edit/retry/outbox behavior has regression coverage.
- Personal and group memory are isolated; only verified group admins can manage that group's memory.
- Full group-memory clear invalidates summaries, caches and queued updates.
- Web panel can read private/group conversations and send/broadcast, but cannot access memory, preferences or settings at either UI or API level.
- Broadcast recipients are snapshotted and eligible; rate limits and failures are handled.
- Migrations preserve user data and historical migrations remain unchanged.
- CI, typecheck, full tests and Wrangler dry-run pass on the exact candidate commit.
- The maintainer completes real Telegram tests separately.

## 12. Explicit non-goals

No new model/provider options, no cross-provider fallback, no Kitesurf browser service, no Temporal-based reminders, no Telegram Mini App, no reminders/schedules/voice automation, no web-panel memory/preferences/settings, no production deployment or production data mutation by the coding agent.
