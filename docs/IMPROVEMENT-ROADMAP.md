# Nyra implementation roadmap

**Approved target:** 2026-12-04  
**Status:** Planned; implementation and CI evidence are not yet established  
**Authoritative detail:** [TARGET-ARCHITECTURE-PLAN.md](TARGET-ARCHITECTURE-PLAN.md)

This roadmap replaces the previous improvement backlog as the active execution plan. Completed items from the earlier architecture remain part of repository history; they are not evidence that the new target has been implemented.

## Phase 0 — Baseline and source audit

- [ ] Read the target architecture, product scope, constitution and agent guide.
- [ ] Inspect latest main and create one focused implementation branch.
- [ ] Record baseline typecheck, complete tests and Wrangler dry-run.
- [ ] Inventory every AI provider/model path, including memory, summaries, vision and tool follow-up.
- [ ] Inventory D1 model/provider tables, settings, migrations and encrypted credentials.
- [ ] Map webhook ingress, current Queue producer/consumer, D1 ordering leases, retry and DLQ.
- [ ] Map every Telegram send/edit/reply call and existing message archive/outbox behavior.
- [ ] Map personal memory lifecycle, group memory support, group-admin verification and derived summaries.
- [ ] Map all web admin UI routes, API routes, permissions and broadcast code.
- [ ] Produce a data-retention matrix and migration/rollback plan before changing schema.

**Exit gate:** A verified source map and baseline report; no production mutation.

## Phase 1 — Fixed Groq and multi-key Durable Object

- [ ] Verify the exact Qwen3.8 27B model ID with Groq.
- [ ] Implement one Groq adapter and one fixed model constant.
- [ ] Parse one or more keys from the GROQ_API_KEYS Worker secret.
- [ ] Implement GroqKeyManager Durable Object with atomic key leases and round-robin selection.
- [ ] Add per-key cooldown, Retry-After/rate-header parsing, invalid-key quarantine and recovery.
- [ ] Keep network calls outside DO critical sections; do not proxy/serialize model traffic through the global DO.
- [ ] Route chat, memory, summaries and tool follow-up through this adapter.
- [ ] Remove model catalog, model selection, other providers, Cloudflare AI model paths and cross-provider fallback.
- [ ] Add tests for one key, many keys, concurrent acquisition, 429 rotation, 401/403 quarantine, transient failures, all-keys-cooling and secret redaction.

**Exit gate:** Every AI path uses Groq/Qwen3.8 27B only; no model/provider selector or alternate model path remains.

## Phase 2 — Per-conversation orchestration and selective queues

- [ ] Implement per-conversation Durable Object identity and ordering.
- [ ] Keep durable Telegram update deduplication.
- [ ] Implement direct fast path for ordinary short messages and simple commands.
- [ ] Queue only long tool continuations, heavy file/media processing and bounded multi-step work.
- [ ] Persist job/continuation state before enqueue.
- [ ] Make fast-path to Queue transition atomic and safe under timeout races.
- [ ] Preserve cross-chat concurrency and same-chat ordering.
- [ ] Preserve bounded retries, DLQ and idempotent consumer behavior.
- [ ] Add tests for duplicates, parallel chats, same-chat order, timeout handoff, replay and queue redelivery.

**Exit gate:** Normal messages do not wait for Queue; long jobs are durable and cannot execute/deliver twice because of a race.

## Phase 3 — Tool calling and Telegram Messenger

- [ ] Standardize tool registry, JSON schemas, authorization and output budgets.
- [ ] Verify web search/fetch and SSRF controls; resolve or explicitly mitigate DNS rebinding.
- [ ] Add bounded tool loops and side-effect idempotency.
- [ ] Centralize Telegram send/edit/reply/chat-action/progress operations.
- [ ] Add persistent Outbox with message IDs, attempts and ambiguous delivery state.
- [ ] Implement safe message splitting, parse fallback, edit throttling and Retry-After handling.
- [ ] Prefer one editable progress message for long jobs; send short answers directly.
- [ ] Add focused Telegram API mock tests for 429, 5xx, timeout, invalid entities, no-op edit, blocked user and inaccessible group.

**Exit gate:** No ad-hoc Telegram delivery path bypasses the Messenger; failures are classified and recoverable without claiming exactly-once delivery.

## Phase 4 — Personal and group memory

- [ ] Audit current personal memory schema, tools, summaries and retention.
- [ ] Preserve personal memory isolation per user.
- [ ] Add/normalize group memory isolation per group using forward-only migrations.
- [ ] Implement group-memory view/add/edit/delete/clear in a private Telegram flow.
- [ ] Verify the user's current Telegram administrator role in the target group on every sensitive operation.
- [ ] Require explicit confirmation for full clear.
- [ ] Invalidate summaries, caches, embeddings/indexes and queued memory jobs after clear.
- [ ] Add audit events without retaining deleted memory content.
- [ ] Prove no cross-group or personal-memory access is possible.
- [ ] Preserve existing user/group memory data through staging migration tests.

**Exit gate:** Group admins can manage only their own group's shared memory; personal memory remains private.

## Phase 5 — Unified read-only conversation panel and broadcast

- [ ] Consolidate private and group conversation lists into clearly separate categories.
- [ ] Preserve read-only history, search/filter and pagination.
- [ ] Remove panel memory, preferences, profile/settings, group settings and model/provider/key features.
- [ ] Remove/deny forbidden backend APIs; hiding UI alone is insufficient.
- [ ] Allow sending a new message to one selected private user or group.
- [ ] Implement private-user, group, selected-audience and global broadcasts.
- [ ] Define and test eligibility for started users, blocked users, bot group membership and send permissions.
- [ ] Snapshot recipients, preview counts/content and require explicit confirmation.
- [ ] Deliver campaigns through Queue with rate limits, retries, pause/cancel and result tracking.
- [ ] Add authorization tests proving panel cannot read or mutate memory/preferences/settings or historical messages.

**Exit gate:** Panel can read conversations and initiate outbound messages only; broadcasts target eligible, snapshotted recipients.

## Phase 6 — Data cleanup, security and release candidate

- [ ] Remove obsolete provider/model code and dependencies after a complete source/reference audit.
- [ ] Add forward-only migrations only; never edit historical migrations.
- [ ] Back up and verify staging D1 data before destructive cleanup.
- [ ] Resolve the DNS-rebinding/SSRF residual risk or remove the unsafe capability.
- [ ] Review ADMIN_IDS privacy and migration without risking admin lockout.
- [ ] Verify Durable Object bindings/migrations, Queue bindings and Wrangler compatibility.
- [ ] Run typecheck, complete test suite, security tests and Wrangler dry-run on the exact candidate SHA.
- [ ] Review complete diff and report unresolved risks.
- [ ] Do not deploy or mutate production secrets/data without explicit authorization.

**Exit gate:** Exact-commit CI is green, migration evidence is recorded, no unresolved P0/P1 issue is hidden.

## Phase 7 — Maintainer Telegram acceptance

- [ ] Provide the maintainer a manual acceptance checklist for private chat, group chat, tools, multi-key rotation, long jobs, group memory administration, panel messaging and broadcasts.
- [ ] Maintainer performs real Telegram tests.
- [ ] Record maintainer-confirmed results; do not claim E2E success before confirmation.

**Exit gate:** Maintainer confirms real Telegram behavior.

## Release policy

- No production deploy by the coding agent unless separately authorized.
- No production D1 reset or destructive mutation.
- No production secret changes without explicit approval and a verified rollback plan.
- No phase is complete from documentation alone; require implementation, tests and evidence.