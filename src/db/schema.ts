import type { NyraEnv } from "../../types/env.js";
import type { TelegramId } from "../../types/domain.js";
// D1 schema bootstrap, versioned migrations and periodic housekeeping.
// Owns the one-shot guarded init path (`ensureSchema` / `maybeInitSchema`).
import { CONTEXT_TTL, DEFAULT_PERSONALITIES, RETIRED_PERSONALITY_IDS, SCHEMA_PROBE_INTERVAL_MS } from "../config.js";
import { ROUTING_MIGRATIONS } from "./schema-routing.js";
import { now } from "../utils.js";

let schemaReady = false;
// Set once this isolate has confirmed the database carries every shipped
// migration. `ensureSchema` is on the hot path (every queue batch), so the
// comparison must not cost a D1 read per request — but a new deployment must
// still apply its own migrations instead of waiting for a KV probe window.
let migrationsSettled = false;

// Inlined as a SQL literal list rather than bound parameters because migrations
// run through `DB.batch` with pre-built statements. The ids are code constants,
// never user input.
const RETIRED_PERSONALITY_SQL = RETIRED_PERSONALITY_IDS.map(function (id) { return "'" + id + "'"; }).join(",");


async function isMigrationApplied(env: NyraEnv, id: number) {
  try {
    const row = await env.DB.prepare("SELECT id FROM schema_migrations WHERE id = ?").bind(id).first();
    return !!row;
  } catch {
    // A missing schema_migrations table means this is a fresh database.
    return false;
  }
}

export async function ensureSchema(env: NyraEnv) {
  if (schemaReady) {
    // Base tables already exist in this isolate, but the database itself may
    // still owe a migration that shipped with a newer deployment. One indexed
    // read per isolate, then never again.
    if (migrationsSettled) return;
    migrationsSettled = true;
    try { if (!(await hasPendingMigrations(env))) return; }
    catch (err) { console.error("Migration probe failed:", (err instanceof Error ? err.message : String(err))); return; }
    schemaReady = false;
  }
  const retiredStateAlreadyCleaned = await isMigrationApplied(env, 23);
  let statements = [
    "CREATE TABLE IF NOT EXISTS users (telegram_id INTEGER PRIMARY KEY, first_name TEXT, last_name TEXT, username TEXT, language_code TEXT, preferred_name TEXT, personality_id TEXT DEFAULT 'default', custom_instructions TEXT, memory_mode TEXT DEFAULT 'normal', memory_data TEXT DEFAULT '{}', usage_stats TEXT DEFAULT '{}', fallback_enabled INTEGER DEFAULT 1, msg_counter INTEGER DEFAULT 0, active_connection_id TEXT, active_route_id TEXT, locale TEXT, onboarding_state TEXT, onboarding_completed INTEGER DEFAULT 0, onboarding_version INTEGER DEFAULT 0, onboarding_started_at INTEGER, active_profile_id TEXT, created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)",
    "CREATE INDEX IF NOT EXISTS idx_users_last_seen ON users(last_seen_at)",
    "CREATE TABLE IF NOT EXISTS chats (chat_id INTEGER PRIMARY KEY, chat_type TEXT NOT NULL, title TEXT, enabled INTEGER DEFAULT 1, mode TEXT DEFAULT 'enabled', disabled_by_admin INTEGER DEFAULT 0, summary TEXT DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)",
    "CREATE INDEX IF NOT EXISTS idx_chats_enabled ON chats(enabled)",
    "CREATE TABLE IF NOT EXISTS personalities (personality_id TEXT PRIMARY KEY, name TEXT NOT NULL, prompt TEXT NOT NULL, enabled INTEGER DEFAULT 1, is_builtin INTEGER DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)",
    "CREATE TABLE IF NOT EXISTS custom_personalities (personality_id TEXT PRIMARY KEY, telegram_id INTEGER NOT NULL, name TEXT NOT NULL, description TEXT, prompt TEXT NOT NULL, enabled INTEGER DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)",
    "CREATE INDEX IF NOT EXISTS idx_cpers_user ON custom_personalities(telegram_id)",
    "CREATE TABLE IF NOT EXISTS ai_connections (connection_id TEXT PRIMARY KEY, telegram_id INTEGER NOT NULL, label TEXT NOT NULL, provider TEXT NOT NULL, base_url TEXT, model TEXT NOT NULL, encrypted_key TEXT NOT NULL, key_iv TEXT NOT NULL, encryption_version INTEGER DEFAULT 2, enabled INTEGER DEFAULT 1, is_global INTEGER DEFAULT 0, is_default INTEGER DEFAULT 0, description TEXT, display_order INTEGER DEFAULT 100, last_test_at INTEGER, last_test_status TEXT, last_test_error TEXT, last_test_latency_ms INTEGER, last_test_diagnostic TEXT, consecutive_failures INTEGER DEFAULT 0, last_success_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)",
    "CREATE INDEX IF NOT EXISTS idx_conn_user ON ai_connections(telegram_id, enabled)",
    "CREATE INDEX IF NOT EXISTS idx_conn_global ON ai_connections(is_global, enabled, is_default)",
    "CREATE TABLE IF NOT EXISTS thread_messages (chat_id INTEGER NOT NULL, message_id INTEGER NOT NULL, thread_id INTEGER NOT NULL, user_id INTEGER, role TEXT NOT NULL, content TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (chat_id, message_id))",
    "CREATE INDEX IF NOT EXISTS idx_thread_messages_thread ON thread_messages(chat_id, thread_id, created_at)",
    "CREATE TABLE IF NOT EXISTS blocked_users (telegram_id INTEGER PRIMARY KEY, reason TEXT, blocked_at INTEGER NOT NULL, blocked_by INTEGER NOT NULL)",
    "CREATE TABLE IF NOT EXISTS processed_updates (update_id INTEGER PRIMARY KEY, received_at INTEGER NOT NULL)",
    "CREATE INDEX IF NOT EXISTS idx_processed_updates_received ON processed_updates(received_at)",
    "CREATE TABLE IF NOT EXISTS routes (route_id TEXT PRIMARY KEY, telegram_id INTEGER NOT NULL, label TEXT NOT NULL, provider TEXT NOT NULL, base_url TEXT, is_default INTEGER DEFAULT 0, display_order INTEGER DEFAULT 100, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)",
    "CREATE INDEX IF NOT EXISTS idx_routes_user ON routes(telegram_id, is_default)",
    "CREATE TABLE IF NOT EXISTS route_models (model_id TEXT PRIMARY KEY, route_id TEXT NOT NULL, model TEXT NOT NULL, label TEXT, is_default INTEGER DEFAULT 0, display_order INTEGER DEFAULT 100, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)",
    "CREATE INDEX IF NOT EXISTS idx_route_models_route ON route_models(route_id, is_default)",
    "CREATE TABLE IF NOT EXISTS route_tokens (token_id TEXT PRIMARY KEY, route_id TEXT NOT NULL, label TEXT, encrypted_key TEXT NOT NULL, key_iv TEXT NOT NULL, encryption_version INTEGER DEFAULT 2, enabled INTEGER DEFAULT 1, is_primary INTEGER DEFAULT 0, display_order INTEGER DEFAULT 100, consecutive_failures INTEGER DEFAULT 0, last_success_at INTEGER, last_used_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)",
    "CREATE INDEX IF NOT EXISTS idx_route_tokens_route ON route_tokens(route_id, is_primary)",
    "CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL, updated_by INTEGER)",
    // Per-user, per-UTC-day consumption of the admin-provided global ("shared
    // service") connections. Kept separate from `connection_usage` because
    // quotas are per user, not per connection: an admin may run several global
    // models and the user's daily allowance must be shared across all of them.
    "CREATE TABLE IF NOT EXISTS shared_service_usage (telegram_id INTEGER NOT NULL, date TEXT NOT NULL, requests_count INTEGER NOT NULL DEFAULT 0, tokens_used INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (telegram_id, date))",
    "CREATE INDEX IF NOT EXISTS idx_shared_usage_date ON shared_service_usage(date)",
    // One row per transcribed Telegram voice message. The primary key is the
    // (chat_id, message_id) pair, so at-most-once transcription is a database
    // guarantee: a second attempt loses the INSERT OR IGNORE race and reuses the
    // stored transcript instead of calling the provider again.
    "CREATE TABLE IF NOT EXISTS voice_transcripts (chat_id INTEGER NOT NULL, message_id INTEGER NOT NULL, transcript TEXT, status TEXT NOT NULL DEFAULT 'pending', error TEXT, created_at INTEGER NOT NULL, PRIMARY KEY (chat_id, message_id))",
    "CREATE INDEX IF NOT EXISTS idx_voice_transcripts_created ON voice_transcripts(created_at)",
    "CREATE TABLE IF NOT EXISTS schema_migrations (id INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)"
  ];
  // These definitions exist only to bring older databases to a known legacy
  // shape before migrations 1–23 run. Migration 23 removes the retired tables;
  // once it is recorded, the bootstrap below deliberately skips recreating them.
  const retiredSchemaPrefixes = [
    "CREATE TABLE IF NOT EXISTS ai_connections",
    "CREATE INDEX IF NOT EXISTS idx_conn_",
    "CREATE TABLE IF NOT EXISTS routes",
    "CREATE INDEX IF NOT EXISTS idx_routes_",
    "CREATE TABLE IF NOT EXISTS route_models",
    "CREATE INDEX IF NOT EXISTS idx_route_models_",
    "CREATE TABLE IF NOT EXISTS route_tokens",
    "CREATE INDEX IF NOT EXISTS idx_route_tokens_",
    "CREATE TABLE IF NOT EXISTS shared_service_usage",
    "CREATE INDEX IF NOT EXISTS idx_shared_usage_",
    "CREATE TABLE IF NOT EXISTS voice_transcripts",
    "CREATE INDEX IF NOT EXISTS idx_voice_transcripts_"
  ];
  const retiredBootstrap = statements.filter(function (sql) {
    return retiredSchemaPrefixes.some(function (prefix) { return sql.indexOf(prefix) === 0; });
  });
  statements = statements.filter(function (sql) { return retiredBootstrap.indexOf(sql) === -1; });
  if (!retiredStateAlreadyCleaned) statements.push.apply(statements, retiredBootstrap);

  const schemaErrors: string[] = [];
  for (let i = 0; i < statements.length; i++) {
    try { await env.DB.prepare(statements[i]).run(); }
    catch (err) { console.error("Schema statement failed:", (err instanceof Error ? err.message : String(err))); schemaErrors.push((err instanceof Error ? err.message : String(err))); }
  }
  const alters = [
    ["users", "active_connection_id", "TEXT"],
    ["users", "active_route_id", "TEXT"],
    ["users", "fallback_enabled", "INTEGER DEFAULT 1"],
    ["users", "msg_counter", "INTEGER DEFAULT 0"],
    ["users", "coding_mode", "INTEGER DEFAULT 0"],
    ["ai_connections", "is_global", "INTEGER DEFAULT 0"],
    ["ai_connections", "is_default", "INTEGER DEFAULT 0"],
    ["ai_connections", "description", "TEXT"],
    ["ai_connections", "display_order", "INTEGER DEFAULT 100"],
    ["ai_connections", "last_test_diagnostic", "TEXT"],
    ["ai_connections", "is_fast", "INTEGER DEFAULT 0"],
    // Whether the model accepts image input. When enabled, photos the user
    // sends (and the current message's images) are attached to the request as
    // OpenAI-style image_url data URLs; otherwise images are described as text.
    ["ai_connections", "supports_vision", "INTEGER DEFAULT 0"],
    ["ai_connections", "supports_tools", "INTEGER DEFAULT 1"],
    // IANA timezone of the user (e.g. "Asia/Tehran"). Keep it for accurate
    // wall-clock context in model prompts and locale-aware admin timestamps.
    ["users", "timezone", "TEXT"],
    // Locale + persistent onboarding state. Existing rows get their locale
    // backfilled from Telegram's language_code by migration 10; new rows start
    // with onboarding_completed = 0 so the welcome flow runs exactly once.
    ["users", "locale", "TEXT"],
    ["users", "onboarding_state", "TEXT"],
    ["users", "onboarding_completed", "INTEGER DEFAULT 0"],
    ["users", "onboarding_version", "INTEGER DEFAULT 0"],
    ["users", "onboarding_started_at", "INTEGER"],
    // Retired user-selected routing profile. Kept in the legacy bootstrap
    // shape only so migration 23 can remove it from existing installations.
    ["users", "active_profile_id", "TEXT"],
    // Reliable inbound activity (not throttled) and proactive check-in settings.
    // Proactive is opt-in; all defaults keep the feature off until the user enables it.
    ["users", "last_inbound_at", "INTEGER"],
    ["users", "proactive_enabled", "INTEGER NOT NULL DEFAULT 0"],
    ["users", "proactive_threshold_hours", "INTEGER NOT NULL DEFAULT 24"],
    ["users", "proactive_quiet_start", "INTEGER"],
    ["users", "proactive_quiet_end", "INTEGER"],
    ["users", "proactive_last_sent_at", "INTEGER"],
    ["users", "proactive_episode_key", "TEXT"],
    // Admin-disabled groups are distinguished from groups that were merely
    // never enabled (the old default). Migration 10 enables the latter only.
    ["chats", "disabled_by_admin", "INTEGER DEFAULT 0"]
  ];
  const retiredUserColumns = new Set([
    "active_connection_id", "active_route_id", "fallback_enabled", "active_profile_id",
    "last_inbound_at", "proactive_enabled", "proactive_threshold_hours",
    "proactive_quiet_start", "proactive_quiet_end", "proactive_last_sent_at",
    "proactive_episode_key"
  ]);
  const activeAlters = retiredStateAlreadyCleaned
    ? alters.filter(function (item) {
      return item[0] !== "ai_connections"
        && !(item[0] === "users" && retiredUserColumns.has(item[1]));
    })
    : alters;
  for (let i = 0; i < activeAlters.length; i++) {
    const table = activeAlters[i][0];
    const column = activeAlters[i][1];
    const def = activeAlters[i][2];
    try {
      const cols = await env.DB.prepare("PRAGMA table_info(" + table + ")").all();
      const hasCol = (cols.results || []).some(function (c) { return c.name === column; });
      if (!hasCol) await env.DB.prepare("ALTER TABLE " + table + " ADD COLUMN " + column + " " + def).run();
    } catch (err) {
      // A concurrent isolate may have added the same column first — benign.
      if (String((err instanceof Error ? err.message : String(err)) || "").toLowerCase().indexOf("duplicate column") !== -1) continue;
      console.error("Alter " + table + "." + column + " failed:", (err instanceof Error ? err.message : String(err)));
      schemaErrors.push((err instanceof Error ? err.message : String(err)));
    }
  }
  if (schemaErrors.length > 0) {
    throw new Error("Schema initialization failed: " + schemaErrors.join("; "));
  }
  await runPendingMigrations(env);
  const ts = now();
  for (let i = 0; i < DEFAULT_PERSONALITIES.length; i++) {
    const p = DEFAULT_PERSONALITIES[i];
    try {
      await env.DB.prepare("INSERT INTO personalities (personality_id, name, prompt, enabled, is_builtin, created_at, updated_at) VALUES (?, ?, ?, 1, 1, ?, ?) ON CONFLICT(personality_id) DO UPDATE SET name = excluded.name, prompt = excluded.prompt, updated_at = excluded.updated_at WHERE personalities.is_builtin = 1")
        .bind(p.id, p.name, p.prompt, ts, ts).run();
    } catch (err) {
      try {
        await env.DB.prepare("INSERT OR IGNORE INTO personalities (personality_id, name, prompt, enabled, is_builtin, created_at, updated_at) VALUES (?, ?, ?, 1, 1, ?, ?)")
          .bind(p.id, p.name, p.prompt, ts, ts).run();
      } catch (e2) { console.error("Seed personality failed:", (e2 instanceof Error ? e2.message : String(e2))); }
    }
  }
  await runMaintenance(env);
  schemaReady = true;
  migrationsSettled = true;
}

// One-time, versioned schema/data migrations. Destructive statements live here —
// they run exactly once (tracked in schema_migrations) instead of on every cold
// start, and failures propagate instead of being swallowed.
const CORE_MIGRATIONS = [
  {
    id: 1,
    label: "drop legacy continuation_states; retire builtin coder/personality ids",
    statements: [
      "DROP TABLE IF EXISTS continuation_states",
      "DELETE FROM personalities WHERE personality_id IN ('coder','professional') AND is_builtin = 1",
      "UPDATE users SET personality_id = 'default', updated_at = CAST(strftime('%s','now') AS INTEGER) WHERE personality_id IN ('coder','professional')"
    ]
  },
  {
    id: 2,
    label: "add broadcast tables for admin mass-messaging",
    statements: [
      "CREATE TABLE IF NOT EXISTS broadcasts (broadcast_id TEXT PRIMARY KEY, created_by INTEGER NOT NULL, message TEXT NOT NULL, target_type TEXT NOT NULL, target_filter TEXT, status TEXT DEFAULT 'draft', total_count INTEGER DEFAULT 0, sent_count INTEGER DEFAULT 0, failed_count INTEGER DEFAULT 0, created_at INTEGER NOT NULL, started_at INTEGER, completed_at INTEGER)",
      "CREATE INDEX IF NOT EXISTS idx_broadcasts_status ON broadcasts(status, created_at)",
      "CREATE TABLE IF NOT EXISTS broadcast_recipients (id INTEGER PRIMARY KEY AUTOINCREMENT, broadcast_id TEXT NOT NULL, recipient_id INTEGER NOT NULL, status TEXT DEFAULT 'pending', error_message TEXT, created_at INTEGER NOT NULL, sent_at INTEGER, claimed_at INTEGER, UNIQUE(broadcast_id, recipient_id))",
      "CREATE INDEX IF NOT EXISTS idx_broadcast_recipients_status ON broadcast_recipients(broadcast_id, status)",
      "CREATE INDEX IF NOT EXISTS idx_broadcast_recipients_claimed ON broadcast_recipients(broadcast_id, status, claimed_at)"
    ]
  },
  {
    id: 3,
    label: "add connection usage tracking table",
    statements: [
      "CREATE TABLE IF NOT EXISTS connection_usage (id INTEGER PRIMARY KEY AUTOINCREMENT, connection_id TEXT NOT NULL, telegram_id INTEGER NOT NULL, tokens_used INTEGER DEFAULT 0, requests_count INTEGER DEFAULT 0, date TEXT NOT NULL, UNIQUE(connection_id, telegram_id, date))",
      "CREATE INDEX IF NOT EXISTS idx_connection_usage_conn ON connection_usage(connection_id, date)",
      "CREATE INDEX IF NOT EXISTS idx_connection_usage_user ON connection_usage(telegram_id, date)"
    ]
  },
  {
    id: 4,
    label: "add failed_updates table for DLQ logging",
    statements: [
      "CREATE TABLE IF NOT EXISTS failed_updates (id INTEGER PRIMARY KEY AUTOINCREMENT, update_id INTEGER NOT NULL, user_id INTEGER, chat_id INTEGER, message_text TEXT, error_info TEXT, created_at INTEGER NOT NULL, replayed_at INTEGER)",
      "CREATE INDEX IF NOT EXISTS idx_failed_updates_created ON failed_updates(created_at DESC)"
    ]
  },
  {
    id: 5,
    label: "add reminders and reminder delivery attempts",
    statements: [
      // `start_at` is the user-visible first occurrence (UTC seconds).
      // `next_run_at` is the due instant the scheduler polls — it equals
      // `start_at` until the reminder fires, then advances to the next
      // recurrence. Storing both means a recurring reminder never loses its
      // anchor (so "every month on the 31st" cannot silently drift) and a
      // completed one keeps the time it was created for.
      "CREATE TABLE IF NOT EXISTS reminders (id INTEGER PRIMARY KEY AUTOINCREMENT, telegram_id INTEGER NOT NULL, chat_id INTEGER, title TEXT NOT NULL, description TEXT, start_at INTEGER NOT NULL, next_run_at INTEGER NOT NULL, timezone TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', recurrence TEXT, occurrence INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0, claim_token TEXT, claimed_at INTEGER, last_attempt_at INTEGER, last_error TEXT, sent_at INTEGER, completed_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)",
      // The due query is `status = 'pending' AND next_run_at <= ?`, so this
      // index must lead with status; `id` is appended to make the row order
      // deterministic when two reminders share a due second.
      "CREATE INDEX IF NOT EXISTS idx_reminders_due ON reminders(status, next_run_at, id)",
      // Owner-scoped listing (`/reminders`, Mini App). Ordered by due time so
      // paging can use a stable keyset instead of OFFSET.
      "CREATE INDEX IF NOT EXISTS idx_reminders_user ON reminders(telegram_id, status, next_run_at, id)",
      "CREATE TABLE IF NOT EXISTS reminder_delivery_attempts (id INTEGER PRIMARY KEY AUTOINCREMENT, reminder_id INTEGER NOT NULL, attempt INTEGER NOT NULL, status TEXT NOT NULL, error TEXT, created_at INTEGER NOT NULL)",
      "CREATE INDEX IF NOT EXISTS idx_reminder_attempts_reminder ON reminder_delivery_attempts(reminder_id, created_at DESC)"
    ]
  },
  {
    id: 6,
    label: "initialize Workers AI policy disabled",
    statements: [
      "INSERT OR IGNORE INTO app_settings (key, value, updated_at, updated_by) VALUES ('workers_ai_policy', 'disabled', CAST(strftime('%s','now') AS INTEGER), NULL)",
      "INSERT OR IGNORE INTO app_settings (key, value, updated_at, updated_by) VALUES ('workers_ai_model', '@cf/meta/llama-3.1-8b-instruct', CAST(strftime('%s','now') AS INTEGER), NULL)"
    ]
  },
  {
    id: 7,
    label: "retire builtin personalities: " + RETIRED_PERSONALITY_IDS.join(", "),
    statements: [
      "DELETE FROM personalities WHERE is_builtin = 1 AND personality_id IN (" + RETIRED_PERSONALITY_SQL + ")",
      "UPDATE users SET personality_id = 'default', updated_at = CAST(strftime('%s','now') AS INTEGER) WHERE personality_id IN (" + RETIRED_PERSONALITY_SQL + ")"
    ]
  },
  {
    // Re-runs the purge for the ids added after migration 7 was already applied
    // (`professional`, `coder`). Same idempotent statements, new migration id.
    id: 8,
    label: "retire expanded builtin personality list",
    statements: [
      "DELETE FROM personalities WHERE is_builtin = 1 AND personality_id IN (" + RETIRED_PERSONALITY_SQL + ")",
      "UPDATE users SET personality_id = 'default', updated_at = CAST(strftime('%s','now') AS INTEGER) WHERE personality_id IN (" + RETIRED_PERSONALITY_SQL + ")"
    ]
  },
  {
    // Global connections created by the Telegram wizard (and by the very first
    // Mini App writes) were stored with is_default = 0, so
    // `resolveUserActiveConnection` only reached them by falling back to
    // conns[0]. That is deterministic only by accident of ordering. Promotion
    // here is idempotent and additive: exactly one enabled global becomes the
    // default, and only when no enabled global is marked.
    id: 9,
    label: "promote one enabled global connection to default",
    statements: [
      "UPDATE ai_connections SET is_default = 1, updated_at = CAST(strftime('%s','now') AS INTEGER) WHERE connection_id = (SELECT connection_id FROM ai_connections WHERE is_global = 1 AND enabled = 1 ORDER BY display_order ASC, created_at ASC, connection_id ASC LIMIT 1) AND NOT EXISTS (SELECT 1 FROM ai_connections WHERE is_global = 1 AND enabled = 1 AND is_default = 1)"
    ]
  },
  {
    // Locale, onboarding and the group-activation default. Additive only: no
    // row is deleted and no user-owned value is overwritten. Existing users get
    // a locale inferred from Telegram's language_code and are marked
    // onboarding-complete so the new flow never interrupts them mid-conversation.
    id: 10,
    label: "add locale preference, group activation defaults and maintenance switch row",
    statements: [
      "INSERT OR IGNORE INTO app_settings (key, value, updated_at, updated_by) VALUES ('default_locale', 'en-US', CAST(strftime('%s','now') AS INTEGER), NULL)",
      "INSERT OR IGNORE INTO app_settings (key, value, updated_at, updated_by) VALUES ('maintenance_enabled', '0', CAST(strftime('%s','now') AS INTEGER), NULL)",
      "UPDATE users SET locale = CASE WHEN lower(COALESCE(language_code, '')) LIKE 'fa%' THEN 'fa-IR' ELSE 'en-US' END WHERE locale IS NULL OR locale NOT IN ('en-US', 'fa-IR')",
      // Groups were auto-inserted disabled before this release. Enable those
      // legacy rows once; a group an admin later disables is marked
      // disabled_by_admin = 1 and is never touched by this migration again.
      "UPDATE chats SET enabled = 1, mode = 'enabled', updated_at = CAST(strftime('%s','now') AS INTEGER) WHERE enabled = 0 AND COALESCE(mode, 'disabled') = 'disabled' AND COALESCE(disabled_by_admin, 0) = 0"
    ]
  },
  {
    // Everyone who already exists when this migration ships has used the bot
    // before, so they must not be thrown into onboarding. New users are created
    // with onboarding_completed = 0 and are unaffected.
    id: 11,
    label: "mark pre-existing users as onboarding-complete",
    statements: [
      "UPDATE users SET onboarding_completed = 1, onboarding_state = NULL, updated_at = CAST(strftime('%s','now') AS INTEGER) WHERE COALESCE(onboarding_completed, 0) = 0"
    ]
  },
  {
    // Reliable inbound activity + proactive check-in settings.
    // last_inbound_at is updated on every qualifying private user message
    // (not throttled like last_seen_at). Proactive is opt-in and off by default.
    id: 12,
    label: "add last_inbound_at and proactive check-in settings",
    statements: [
      "ALTER TABLE users ADD COLUMN last_inbound_at INTEGER",
      "ALTER TABLE users ADD COLUMN proactive_enabled INTEGER NOT NULL DEFAULT 0",
      "ALTER TABLE users ADD COLUMN proactive_threshold_hours INTEGER NOT NULL DEFAULT 24",
      "ALTER TABLE users ADD COLUMN proactive_quiet_start INTEGER",
      "ALTER TABLE users ADD COLUMN proactive_quiet_end INTEGER",
      "ALTER TABLE users ADD COLUMN proactive_last_sent_at INTEGER",
      "ALTER TABLE users ADD COLUMN proactive_episode_key TEXT",
      "CREATE INDEX IF NOT EXISTS idx_users_proactive_due ON users(proactive_enabled, last_inbound_at, proactive_last_sent_at)",
      "CREATE TABLE IF NOT EXISTS proactive_delivery_attempts (id INTEGER PRIMARY KEY AUTOINCREMENT, telegram_id INTEGER NOT NULL, episode_key TEXT NOT NULL, attempt INTEGER NOT NULL, status TEXT NOT NULL, error TEXT, created_at INTEGER NOT NULL, UNIQUE(telegram_id, episode_key, attempt))",
      "CREATE INDEX IF NOT EXISTS idx_proactive_attempts_user ON proactive_delivery_attempts(telegram_id, created_at DESC)"
    ]
  },
  {
    id: 13,
    label: "add personal message schedules",
    statements: [
      "CREATE TABLE IF NOT EXISTS schedules (id INTEGER PRIMARY KEY AUTOINCREMENT, telegram_id INTEGER NOT NULL, chat_id INTEGER, kind TEXT NOT NULL, title TEXT NOT NULL, message_text TEXT, generation_mode TEXT NOT NULL DEFAULT 'template', recurrence TEXT NOT NULL, local_time TEXT NOT NULL, timezone TEXT NOT NULL, days_of_week TEXT, enabled INTEGER NOT NULL DEFAULT 1, next_run_at INTEGER, last_run_at INTEGER, last_status TEXT, claim_token TEXT, claimed_at INTEGER, attempts INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)",
      "CREATE INDEX IF NOT EXISTS idx_schedules_due ON schedules(enabled, next_run_at, id)",
      "CREATE INDEX IF NOT EXISTS idx_schedules_user ON schedules(telegram_id, enabled, next_run_at)",
      "CREATE TABLE IF NOT EXISTS schedule_delivery_attempts (id INTEGER PRIMARY KEY AUTOINCREMENT, schedule_id INTEGER NOT NULL, occurrence_key TEXT NOT NULL, attempt INTEGER NOT NULL, status TEXT NOT NULL, error TEXT, created_at INTEGER NOT NULL, UNIQUE(schedule_id, occurrence_key, attempt))",
      "CREATE INDEX IF NOT EXISTS idx_schedule_attempts ON schedule_delivery_attempts(schedule_id, created_at DESC)"
    ]
  },
  {
    id: 14,
    label: "add durable chat_logs for admin panel archival",
    statements: [
      "CREATE TABLE IF NOT EXISTS chat_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id INTEGER NOT NULL, chat_type TEXT NOT NULL, message_id INTEGER, user_id INTEGER, role TEXT NOT NULL, content TEXT NOT NULL, media_type TEXT, created_at INTEGER NOT NULL)",
      "CREATE INDEX IF NOT EXISTS idx_chat_logs_chat ON chat_logs(chat_id, created_at DESC, id DESC)",
      "CREATE INDEX IF NOT EXISTS idx_chat_logs_user ON chat_logs(user_id, created_at DESC)",
      "CREATE INDEX IF NOT EXISTS idx_chat_logs_type ON chat_logs(chat_type, created_at DESC)"
    ]
  }
];

const SIMPLIFICATION_MIGRATIONS = [
  {
    id: 23,
    label: "remove retired provider credentials and feature-only persistence",
    statements: [
      // These tables contain only state belonging to explicitly removed features.
      // Core conversations, profiles, usage statistics, broadcasts, groups, and
      // admin records are deliberately not touched.
      "DROP TABLE IF EXISTS routing_profile_entries",
      "DROP TABLE IF EXISTS routing_profiles",
      "DROP TABLE IF EXISTS connection_models",
      "DROP TABLE IF EXISTS connection_usage",
      "DROP TABLE IF EXISTS route_models",
      "DROP TABLE IF EXISTS route_tokens",
      "DROP TABLE IF EXISTS routes",
      "DROP TABLE IF EXISTS ai_connections",
      "DROP TABLE IF EXISTS shared_service_usage",
      "DROP TABLE IF EXISTS voice_transcripts",
      "DROP TABLE IF EXISTS reminder_delivery_attempts",
      "DROP TABLE IF EXISTS reminders",
      "DROP TABLE IF EXISTS proactive_delivery_attempts",
      "DROP TABLE IF EXISTS schedule_delivery_attempts",
      "DROP TABLE IF EXISTS schedules",
      "DROP INDEX IF EXISTS idx_users_proactive_due",
      "ALTER TABLE users DROP COLUMN active_connection_id",
      "ALTER TABLE users DROP COLUMN active_route_id",
      "ALTER TABLE users DROP COLUMN fallback_enabled",
      "ALTER TABLE users DROP COLUMN active_profile_id",
      "ALTER TABLE users DROP COLUMN last_inbound_at",
      "ALTER TABLE users DROP COLUMN proactive_enabled",
      "ALTER TABLE users DROP COLUMN proactive_threshold_hours",
      "ALTER TABLE users DROP COLUMN proactive_quiet_start",
      "ALTER TABLE users DROP COLUMN proactive_quiet_end",
      "ALTER TABLE users DROP COLUMN proactive_last_sent_at",
      "ALTER TABLE users DROP COLUMN proactive_episode_key",
      "DELETE FROM app_settings WHERE key IN ('workers_ai_policy', 'workers_ai_model', 'allow_personal_models', 'personal_model_limit', 'shared_service_enabled', 'shared_daily_request_limit', 'shared_daily_token_limit', 'allow_cross_source_fallback')"
    ]
  },
  {
    id: 24,
    label: "add durable Telegram photo-album staging",
    statements: [
      "CREATE TABLE IF NOT EXISTS telegram_media_groups (chat_id INTEGER NOT NULL, media_group_id TEXT NOT NULL, updated_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending', lease_until INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(chat_id, media_group_id))",
      "CREATE INDEX IF NOT EXISTS idx_telegram_media_groups_updated ON telegram_media_groups(updated_at)",
      "CREATE TABLE IF NOT EXISTS telegram_media_group_items (chat_id INTEGER NOT NULL, media_group_id TEXT NOT NULL, message_id INTEGER NOT NULL, message_json TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(chat_id, media_group_id, message_id))",
      "CREATE INDEX IF NOT EXISTS idx_telegram_media_group_items_created ON telegram_media_group_items(created_at)"
    ]
  },
  {
    id: 25,
    label: "add encrypted shared AI model catalog and per-user model selection",
    statements: [
      "CREATE TABLE IF NOT EXISTS ai_models (id TEXT PRIMARY KEY, label TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL, base_url TEXT NOT NULL, encrypted_api_key TEXT, key_iv TEXT, encryption_version INTEGER NOT NULL DEFAULT 1, enabled INTEGER NOT NULL DEFAULT 1, user_selectable INTEGER NOT NULL DEFAULT 1, fallback_only INTEGER NOT NULL DEFAULT 0, is_default INTEGER NOT NULL DEFAULT 0, supports_vision INTEGER NOT NULL DEFAULT 0, builtin INTEGER NOT NULL DEFAULT 0, display_order INTEGER NOT NULL DEFAULT 100, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)",
      "CREATE INDEX IF NOT EXISTS idx_ai_models_available ON ai_models(enabled, user_selectable, display_order)",
      "ALTER TABLE users ADD COLUMN selected_model_id TEXT",
      "INSERT OR IGNORE INTO ai_models (id, label, provider, model, base_url, enabled, user_selectable, fallback_only, is_default, supports_vision, builtin, display_order, created_at, updated_at) VALUES ('groq_qwen38', 'Groq · Qwen 3.8 27B', 'groq', 'qwen/qwen3.8-27b', 'https://api.groq.com/openai/v1', 1, 1, 0, 1, 1, 1, 10, CAST(strftime('%s','now') AS INTEGER), CAST(strftime('%s','now') AS INTEGER))",
      "INSERT OR IGNORE INTO ai_models (id, label, provider, model, base_url, enabled, user_selectable, fallback_only, is_default, supports_vision, builtin, display_order, created_at, updated_at) VALUES ('cloudflare_qwen38', 'Cloudflare · Qwen 3.8 27B (fallback)', 'cloudflare', '@cf/qwen/qwen3.8-27b', 'https://api.cloudflare.com/client/v4/accounts/ACCOUNT_ID/ai/v1', 1, 0, 1, 0, 1, 1, 20, CAST(strftime('%s','now') AS INTEGER), CAST(strftime('%s','now') AS INTEGER))",
      "INSERT OR IGNORE INTO ai_models (id, label, provider, model, base_url, enabled, user_selectable, fallback_only, is_default, supports_vision, builtin, display_order, created_at, updated_at) VALUES ('cloudflare_glm47', 'Cloudflare · GLM 4.7 Flash', 'cloudflare', '@cf/zai-org/glm-4.7-flash', 'https://api.cloudflare.com/client/v4/accounts/ACCOUNT_ID/ai/v1', 0, 1, 0, 0, 0, 1, 30, CAST(strftime('%s','now') AS INTEGER), CAST(strftime('%s','now') AS INTEGER))",
      "UPDATE app_settings SET value=(SELECT value FROM app_settings WHERE key='emergency_maintenance'), updated_at=CAST(strftime('%s','now') AS INTEGER), updated_by=(SELECT updated_by FROM app_settings WHERE key='emergency_maintenance') WHERE key='maintenance_enabled' AND EXISTS (SELECT 1 FROM app_settings WHERE key='emergency_maintenance')"
    ]
  },
  {
    id: 26,
    label: "serialize concurrent queue batches per conversation",
    statements: [
      "CREATE TABLE IF NOT EXISTS queue_conversation_locks (conversation_key TEXT PRIMARY KEY, lock_token TEXT NOT NULL, lease_until INTEGER NOT NULL)",
      "CREATE INDEX IF NOT EXISTS idx_queue_conversation_locks_lease ON queue_conversation_locks(lease_until)"
    ]
  },
  {
    id: 27,
    label: "track per-conversation queue sequence across concurrent batches",
    statements: [
      "CREATE TABLE IF NOT EXISTS queue_pending_updates (update_id INTEGER PRIMARY KEY, conversation_key TEXT NOT NULL, status INTEGER NOT NULL DEFAULT 0, received_at INTEGER NOT NULL, completed_at INTEGER)",
      "CREATE INDEX IF NOT EXISTS idx_queue_pending_updates_order ON queue_pending_updates(conversation_key, status, update_id)"
    ]
  },
  {
    id: 28,
    label: "switch built-in Cloudflare models to the native Workers AI binding",
    statements: [
      "UPDATE ai_models SET base_url='', updated_at=CAST(strftime('%s','now') AS INTEGER) WHERE provider='cloudflare' AND builtin=1"
    ]
  },
  {
    id: 29,
    label: "add durable admin inbox read cursors",
    statements: [
      "CREATE TABLE IF NOT EXISTS inbox_read_cursors (chat_id INTEGER PRIMARY KEY, last_read_log_id INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL)",
      "CREATE INDEX IF NOT EXISTS idx_inbox_read_cursors_updated ON inbox_read_cursors(updated_at)"
    ]
  },
  {
    id: 30,
    label: "add isolate-independent admin login rate-limit storage",
    statements: [
      "CREATE TABLE IF NOT EXISTS admin_login_limits (ip_hash TEXT PRIMARY KEY, window_started_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0)",
      "CREATE INDEX IF NOT EXISTS idx_admin_login_limits_window ON admin_login_limits(window_started_at)"
    ]
  },
  {
    id: 31,
    label: "add an atomic claim for failed-update replay",
    statements: ["ALTER TABLE failed_updates ADD COLUMN replay_claimed_at INTEGER"]
  },
  {
    id: 32,
    label: "deduplicate archived Telegram messages by chat/message/role",
    statements: ["CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_logs_message_identity ON chat_logs(chat_id,message_id,role) WHERE message_id IS NOT NULL"]
  },
  {
    id: 33,
    label: "add group memory, group memory audit, telegram outbox, memory generation, broadcast suppression and recipient kind",
    statements: [
      "CREATE TABLE IF NOT EXISTS group_memories (entry_id TEXT PRIMARY KEY, chat_id INTEGER NOT NULL, content TEXT NOT NULL, author_id INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)",
      "CREATE INDEX IF NOT EXISTS idx_group_memories_chat ON group_memories(chat_id, created_at)",
      "CREATE TABLE IF NOT EXISTS group_memory_audit (id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id INTEGER NOT NULL, actor_id INTEGER NOT NULL, action TEXT NOT NULL, created_at INTEGER NOT NULL)",
      "CREATE INDEX IF NOT EXISTS idx_group_memory_audit_chat ON group_memory_audit(chat_id, created_at)",
      "CREATE TABLE IF NOT EXISTS telegram_outbox (outbox_id TEXT PRIMARY KEY, conversation_key TEXT NOT NULL, turn_id TEXT, job_id TEXT, chat_id INTEGER NOT NULL, message_id INTEGER, method TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0, last_error_category TEXT, retry_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)",
      "CREATE INDEX IF NOT EXISTS idx_telegram_outbox_status ON telegram_outbox(status, retry_at, created_at)",
      "ALTER TABLE chats ADD COLUMN memory_generation INTEGER NOT NULL DEFAULT 0",
      "ALTER TABLE users ADD COLUMN broadcast_suppressed INTEGER NOT NULL DEFAULT 0",
      "ALTER TABLE broadcast_recipients ADD COLUMN recipient_kind TEXT"
    ]
  }
];

const MIGRATIONS = CORE_MIGRATIONS.concat(ROUTING_MIGRATIONS, SIMPLIFICATION_MIGRATIONS);

// Exposed for offline migration tests (test/migrations*.test.js), which apply
// these statements to an in-memory SQLite database. Not used at runtime.
export { MIGRATIONS as SCHEMA_MIGRATIONS };

async function runPendingMigrations(env: NyraEnv) {
  let appliedIds;
  try {
    const res = await env.DB.prepare("SELECT id FROM schema_migrations").all();
    appliedIds = new Set((res.results || []).map(function (r) { return r.id; }));
  } catch (err) {
    console.error("schema_migrations read failed:", (err instanceof Error ? err.message : String(err)));
    throw err;
  }
  for (let i = 0; i < MIGRATIONS.length; i++) {
    const m = MIGRATIONS[i];
    if (appliedIds.has(m.id)) continue;
    const batch = m.statements.map(function (sql) { return env.DB.prepare(sql); });
    batch.push(env.DB.prepare("INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)").bind(m.id, now()));
    try {
      await env.DB.batch(batch);
      console.log("Applied schema migration " + m.id + ": " + m.label);
    } catch (err) {
      const msg = String(err && (err instanceof Error ? err.message : String(err)) ? (err instanceof Error ? err.message : String(err)) : err).toLowerCase();
      // Columns/tables may already exist if an earlier deploy applied them via
      // the additive `alters` path before the numbered migration was recorded.
      if (msg.indexOf("duplicate column") !== -1 || msg.indexOf("already exists") !== -1) {
        try {
          await env.DB.prepare("INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES (?, ?)").bind(m.id, now()).run();
          console.log("Schema migration " + m.id + " recorded after benign conflict: " + m.label);
          continue;
        } catch (e2) {
          console.error("Schema migration " + m.id + " conflict follow-up failed:", (e2 instanceof Error ? e2.message : String(e2)));
        }
      }
      console.error("Schema migration " + m.id + " failed:", (err instanceof Error ? err.message : String(err)));
      throw err;
    }
  }
}

// Periodic, non-critical housekeeping. Runs at most once per day (KV marker),
// marker written before the deletes so a failing delete does not hammer D1 on
// every request. Failures are logged, never fatal to request handling.
const PURGE_INTERVAL_MS = 24 * 60 * 60 * 1000;

const UPDATE_DEDUP_RETENTION_S = 7 * 24 * 60 * 60;

async function runMaintenance(env: NyraEnv) {
  try {
    const marker = await env.KV.get("nyra:purge:last_run");
    const last = marker ? parseInt(marker, 10) : 0;
    const t = Date.now();
    if (Number.isFinite(last) && t - last < PURGE_INTERVAL_MS) return;
    await env.KV.put("nyra:purge:last_run", String(t), { expirationTtl: 172800 });
    await env.DB.prepare("DELETE FROM thread_messages WHERE created_at < ?").bind(now() - (CONTEXT_TTL * 2)).run();
    await env.DB.prepare("DELETE FROM processed_updates WHERE received_at < ?").bind(Math.floor(Date.now() / 1000) - UPDATE_DEDUP_RETENTION_S).run();
    const staleAlbumsBefore = Date.now() - 24 * 60 * 60 * 1000;
    await env.DB.prepare("DELETE FROM telegram_media_group_items WHERE created_at < ?").bind(staleAlbumsBefore).run();
    await env.DB.prepare("DELETE FROM telegram_media_groups WHERE updated_at < ?").bind(staleAlbumsBefore).run();
    // chat_logs: keep 90 days (free D1 size). shortcut: fixed TTL; upgrade: per-chat caps
    await env.DB.prepare("DELETE FROM chat_logs WHERE created_at < ?").bind(now() - (90 * 24 * 60 * 60)).run();
    console.log("Maintenance purge completed.");
  } catch (err) {
    console.error("Maintenance purge failed:", (err instanceof Error ? err.message : String(err)));
  }
}

// KV-gated schema bootstrap for the zero-config path (status page + cron).
// Marker written BEFORE ensureSchema — same discipline as the purge marker —
// so a failing schema build cannot hammer D1 on every invocation.
const SCHEMA_CHECK_KEY = "nyra:schema:checked_at";

/**
 * True when the database has not yet recorded every migration in `MIGRATIONS`.
 * One indexed read, so it is cheap enough to run before honouring the KV probe
 * window.
 */
export async function hasPendingMigrations(env: NyraEnv) {
  try {
    const res = await env.DB.prepare("SELECT id FROM schema_migrations").all();
    const applied = new Set((res.results || []).map(function (r) { return r.id; }));
    for (let i = 0; i < MIGRATIONS.length; i++) if (!applied.has(MIGRATIONS[i].id)) return true;
    return false;
  } catch (err) {
    // `schema_migrations` missing means nothing has been applied yet.
    return true;
  }
}

export async function maybeInitSchema(env: NyraEnv) {
  try {
    // The probe window must never delay a migration that shipped with this
    // deployment: an already-initialised production database would otherwise
    // wait up to SCHEMA_PROBE_INTERVAL_MS (or forever, if only the webhook path
    // were active) for its schema, and someone would have to run SQL by hand.
    if (!(await hasPendingMigrations(env))) {
      const last = parseInt((await env.KV.get(SCHEMA_CHECK_KEY)) || "0", 10);
      if (Number.isFinite(last) && Date.now() - last < SCHEMA_PROBE_INTERVAL_MS) return;
    }
    await env.KV.put(SCHEMA_CHECK_KEY, String(Date.now()), { expirationTtl: 86400 });
    await ensureSchema(env);
  } catch (err) {
    console.error("Schema initialisation failed:", (err instanceof Error ? err.message : String(err)));
  }
}
