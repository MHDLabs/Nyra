# Implementation Checklist

This checklist tracks the approved 2026-12-04 architecture reset. Detailed design and acceptance criteria are in [TARGET-ARCHITECTURE-PLAN.md](TARGET-ARCHITECTURE-PLAN.md); phase order and exit gates are in [IMPROVEMENT-ROADMAP.md](IMPROVEMENT-ROADMAP.md).

> All items below are pending until code changes and verification evidence exist. Updating documentation does not complete runtime work. Real Telegram acceptance remains the maintainer's responsibility.

## Phase 0 — Baseline and audit

- [ ] Inspect latest main and create one focused implementation branch.
- [ ] Record baseline `npm ci`, typecheck, complete tests and Wrangler dry-run.
- [ ] Inventory all AI/provider/model paths, including memory, summaries, vision and tool follow-up.
- [ ] Inventory D1 schema, migrations, model catalog, encrypted keys and retained user data.
- [ ] Map webhook ingress, Queue, D1 ordering, retries, DLQ and current chat concurrency.
- [ ] Map Telegram send/edit/reply calls, message archive and delivery state.
- [ ] Map personal/group memory and admin authorization.
- [ ] Map web panel UI/API capabilities and broadcast recipient lifecycle.
- [ ] Write data-retention and migration/rollback plan.

## Phase 1 — Fixed Groq and key manager

- [ ] Verify Groq model ID `qwen/qwen3.8-27b`.
- [ ] Implement fixed Groq-only adapter.
- [ ] Implement `GROQ_API_KEYS` parser for one or many keys.
- [ ] Implement GroqKeyManager Durable Object, leases, round-robin and per-key cooldown.
- [ ] Handle 429/Retry-After, 401/403 quarantine, transient errors and all-keys-unavailable.
- [ ] Route chat, memory, summaries and tool follow-up through the same model.
- [ ] Remove model/provider selection and obsolete provider/model paths.
- [ ] Add concurrency, failover and secret-redaction tests.

## Phase 2 — Conversation DO and selective Queue

- [ ] Implement per-conversation Durable Object coordination.
- [ ] Preserve durable update deduplication and same-chat ordering.
- [ ] Implement direct fast path for normal short messages.
- [ ] Queue only long tool continuations, heavy processing and multi-step jobs.
- [ ] Persist job state before enqueue and make consumers idempotent.
- [ ] Make fast-to-async transition atomic under timeout/retry races.
- [ ] Prove unrelated chats run concurrently.
- [ ] Preserve retry and DLQ semantics; add race/replay tests.

## Phase 3 — Tools and Telegram Messenger

- [ ] Standardize tool schemas, validation, permissions, timeouts and budgets.
- [ ] Review SSRF, redirect and DNS-rebinding protections.
- [ ] Centralize Telegram send/edit/reply/progress in one Messenger.
- [ ] Add persistent Outbox and explicit ambiguous-send handling.
- [ ] Add safe text splitting, parse fallback, edit throttling and Retry-After.
- [ ] Add regression tests for Telegram send/edit failure cases.

## Phase 4 — Memory

- [ ] Preserve and audit per-user personal memory.
- [ ] Implement per-group shared memory.
- [ ] Add private Telegram group-memory manager flow.
- [ ] Verify group-admin role live for every sensitive action.
- [ ] Support view/add/edit/delete-entry/clear-all.
- [ ] Require confirmation for clear-all and invalidate derived/queued memory.
- [ ] Add audit events and cross-scope authorization tests.
- [ ] Verify staging migration preserves existing memory and unrelated data.

## Phase 5 — External admin panel and broadcast

- [ ] Separate private and group conversation categories.
- [ ] Keep conversation history read-only, searchable and paginated.
- [ ] Remove memory/preferences/settings/model/provider/key UI and APIs.
- [ ] Allow new direct messages to one user or group.
- [ ] Implement selected private, selected group, all eligible private, all eligible groups and global broadcast.
- [ ] Snapshot and preview recipients; require explicit confirmation.
- [ ] Queue delivery with rate limits, retries and result tracking.
- [ ] Test started/blocked users and current bot group membership/send permissions.
- [ ] Prove panel cannot read or modify memory, preferences, settings or historical messages.

## Phase 6 — Cleanup and verification

- [ ] Remove obsolete code/schema only after reference and data-retention audit.
- [ ] Add forward-only migrations; historical migrations unchanged.
- [ ] Verify staging backup, migration and row preservation.
- [ ] Review ADMIN_IDS and DNS-rebinding/SSRF residuals.
- [ ] Verify Wrangler DO/Queue bindings and migration declarations.
- [ ] Run typecheck, full tests, security tests and Wrangler dry-run on exact candidate SHA.
- [ ] Review full diff and report all remaining risks.
- [ ] No production deploy, secret mutation or destructive D1 operation without explicit authorization.

## Phase 7 — Maintainer Telegram tests

- [ ] Provide the maintainer a manual Telegram acceptance checklist.
- [ ] Maintainer tests private/group chat, key rotation, tools, long jobs, group memory, panel messaging and broadcasts.
- [ ] Record results only after maintainer confirmation.

## Completion rule

A checkbox is completed only with implementation evidence. CI must verify the exact candidate commit. The coding agent must not claim real Telegram end-to-end acceptance; the maintainer performs and confirms those tests.