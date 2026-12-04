# Data retention and migration plan (architecture reset)

Historical migrations are immutable: no migration file is edited, and no
production D1 database is reset, wiped, or mutated by this branch. This
plan records what is retained, what is newly added, and what is
deliberately left in place until a reviewed forward-only migration and
maintainer approval for production rollout exist.

## Retained (runtime still reads/writes)

- `users` — identities, locale, personality, custom instructions,
  `memory_data` (personal memory), usage stats, message counters,
  onboarding state, `broadcast_suppressed` (new in migration 33).
- `chats` — group registrations, titles, enabled state, group summaries,
  `memory_generation` (new in migration 33).
- `thread_messages` / `chat_logs` — conversation history and the durable
  inbox archive.
- `blocked_users` — block state, consulted by broadcast eligibility.
- `broadcasts` / `broadcast_recipients` — campaigns and per-recipient
  outcomes, including the new `recipient_kind` snapshot column.
- `queue_pending_updates`, `processed_updates`, `queue_conversation_locks`
  — ordering/dedup/lease state for the Queue path.
- `failed_updates` — DLQ records (panel replay is removed from the panel,
  but the data is retained).
- `inbox_read_cursors`, `admin_login_limits`, `schema_migrations`,
  settings/trigger tables, reaction configuration, personality tables.

## Added (forward-only migration 33)

- `group_memories` — per-group shared facts (isolated from personal memory).
- `group_memory_audit` — actor/group/action/timestamp only; never stores
  deleted content.
- `telegram_outbox` — persistent delivery records (pending/sent/failed/
  ambiguous/retry_scheduled) for Messenger deliveries.
- `chats.memory_generation`, `users.broadcast_suppressed`,
  `broadcast_recipients.recipient_kind` — see above.

Migration 33 is additive only. It runs through the existing
`ensureSchema` path and is covered by the migration tests (fresh install
and upgrade path). Verify on a staging/local D1 copy before production:
apply migrations to a copy, compare retained row counts and
representative records before/after, and confirm the new tables exist.

## Retained but ignored at runtime (do NOT delete yet)

- `ai_models` (migration 25) and related encrypted provider data
  (`ai_connections`, `route_tokens` encrypted key columns, legacy
  `users.selected_model_id`): the runtime no longer reads them — no
  registry, no catalog, no decryption. They are kept because:
  1. Deleting them is irreversible and no backup/export of their contents
     has been reviewed.
  2. The maintainer has not approved a production rollout that drops them.
  3. Old encrypted keys cannot be re-derived once dropped; if any
     non-Groq credential is still needed elsewhere, deletion would
     destroy it silently.

Removal requires, in order: (a) a D1 backup with recorded row counts,
(b) an export/review of the catalog rows confirming nothing outside
Nyra depends on them, (c) a forward-only migration (new id) that drops
only the proven-obsolete tables/columns, (d) migration tests on a
staging copy, and (e) explicit maintainer approval naming the production
rollout. Until then, treat these tables as read-only legacy data.

## Rollback limits

- Code rollback (redeploy the previous Worker version) is safe: the new
  tables/columns are unused by old code, and old code paths that read
  `ai_models` remain intact in the old build.
- Data rollback after migration 33 has run is limited: dropping the new
  tables would delete group-memory and outbox records created after the
  deploy. Back up D1 before deploy so a restore is possible.
- No production data mutation is performed by this branch, its tests,
  or its CI dry-run. The first production write of the new schema
  happens only when the deployed Worker runs `ensureSchema` after merge
  + deploy, both of which need separate explicit permission.
