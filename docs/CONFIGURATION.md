# Nyra configuration

This guide describes the approved target configuration. It is not evidence that the target runtime has already been implemented. Follow the current deployment workflow and do not remove legacy secrets until the replacement code is deployed and verified.

## 1. Required Worker secrets

Set secrets with Wrangler or the Cloudflare dashboard. Never commit their values.

| Secret | Purpose |
| --- | --- |
| `TELEGRAM_BOT_TOKEN` | Telegram bot token from BotFather |
| `TELEGRAM_SECRET` | Random webhook/setup secret |
| `ADMIN_PANEL_PASSWORD` | Authentication for the external conversation panel |
| `GROQ_API_KEYS` | One or more Groq API keys for the fixed Qwen3.8 27B model |
| `ADMIN_IDS` | Comma-separated numeric Telegram admin IDs — set as a SECRET, never tracked in `wrangler.toml` or git. Set it before deploying a build that removes the old tracked value, or admin commands will be disabled. Verify with `GET /status` after deploy. |

### Groq keys

The target uses exactly one AI provider and one model:

- Provider: Groq
- Model: Qwen3.8 27B
- Fixed model ID: `qwen/qwen3.8-27b`

Configure one or more keys in a single Worker secret:

```bash
wrangler secret put GROQ_API_KEYS
```

Paste the key values separated by commas or newlines, using the delimiter format implemented by the key parser. Example shape only:

```text
gsk_key_one,gsk_key_two,gsk_key_three
```

Do not copy real keys into documentation, shell history, issues, chat, logs or Git. The key manager Durable Object must persist only key indexes/fingerprints and health/cooldown metadata, never plaintext key values.

The runtime must support one key and multiple keys. If all configured keys are invalid or cooling down, Nyra must return a controlled temporary failure instead of retrying forever.

## 2. AI configuration that must not exist

The target must not require or read:

- `AI_MODEL`
- `AI_BASE_URL`
- `AI_API_KEY`
- `AI_SUPPORTS_VISION`
- Provider catalog entries or per-user model selections
- Cloudflare Workers AI model bindings or model fallback settings
- Custom OpenAI-compatible provider endpoints

The fixed model ID and Groq base URL belong in source code, not editable Worker variables or D1 settings. Confirm the model ID against Groq before implementation; do not silently substitute another model.

This restriction applies to AI configuration only. Telegram, webhook, panel-authentication and any still-required application secrets remain separate.

## 3. Durable Object and Queue bindings

The target architecture uses:

- A globally named Groq key-manager Durable Object for atomic key selection, leases and cooldown state.
- Per-conversation Durable Objects for ordering, active-turn ownership, deduplication coordination and fast-to-async transitions.
- Cloudflare Queues only for long-running tool continuations, heavy file/media work and other bounded multi-step jobs.
- A persistent Outbox for Telegram delivery state and message IDs.

Implemented bindings (see `wrangler.toml`): `GROQ_KEY_MANAGER` → `GroqKeyManagerDO` (globally named), `CONVERSATION_DO` → `ConversationDO` (named per conversation), migration tag `v1` declaring both classes. Queue delivery is at-least-once; consumers must be idempotent.

Ordinary short messages must not be sent through a queue simply because they arrived at the webhook. A bounded fast path handles normal turns; only long work is handed off.

## 4. Admin panel access

The external panel authenticates with `ADMIN_PANEL_PASSWORD`. It is limited to:

- Read-only private conversation history.
- Read-only group conversation history.
- Separate private/group conversation lists and filters.
- Sending a new message to one selected private chat or group.
- Broadcast campaigns to selected or all eligible private users/groups.

The panel must not expose memory, user preferences, group settings, model/provider settings, API keys, or historical message edit/delete operations. Enforce this in API authorization and route design, not only in the frontend.

## 5. Broadcast audience rules

Private users must have started the bot and be registered. Known blocked, opted-out or suppressed users are excluded.

Groups must be registered, the bot must still be a member, and it must have permission to send. Groups where the bot was kicked, banned or removed are excluded.

A global campaign is the union of eligible private users and groups. Snapshot the audience at confirmation, display exact counts, require explicit confirmation, deliver through Queue, respect Telegram flood limits and `retry_after`, and persist sent/failed/skipped/blocked results. Telegram does not provide a complete preflight API for discovering every user who blocked the bot; learn that state from delivery failures.

## 6. Safe migration from the current deployment

The current repository may still contain the old D1 model catalog, encrypted provider credentials, Cloudflare AI binding and legacy variables. Do not remove production values as a documentation cleanup step.

Before rollout:
1. Audit all source references and identify the actual production configuration.
2. Back up the current D1 database and record row counts for retained data.
3. Add and test the new Groq secret without exposing it.
4. Implement and verify the Durable Object bindings and migration declarations.
5. Migrate retained memory/conversation data without editing historical migrations.
6. Verify staging behavior and the rollback strategy.
7. Only after the new code is deployed and verified, remove obsolete AI secrets/vars and obsolete catalog state using a reviewed forward-only migration. (This branch already removes the retired `[ai]` binding, `AI_*` vars, and the tracked `ADMIN_IDS` value from configuration; the `ADMIN_IDS` secret and `GROQ_API_KEYS` secret must be set by the owner before deploy — see §1.)

Never reset production D1, delete user data, rotate Telegram secrets, or deploy as part of this documentation task.

## 7. Validation

The coding agent must run the repository's supported checks and report exact evidence:

```bash
npm ci
npm run typecheck
npm run test:all
./node_modules/.bin/wrangler deploy --dry-run
```

The maintainer performs final real-Telegram tests separately. A passing dry-run or unit test is not proof of end-to-end Telegram delivery.