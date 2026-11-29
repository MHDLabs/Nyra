# Nyra — Current Product Scope

**Owner:** MHDLabs  
**Status:** Current architecture as of 2026-11-29  
**Principle:** Keep it simple.

This document describes the current implementation direction. The 2026-11-18 simplification and PR #132 are historical milestones; PR #132 was merged on 2026-11-23. Subsequent commits restored a deliberately scoped administrator-managed model catalog. Do not interpret the earlier simplification text as the current single-model architecture.

## 1. Product shape

Nyra is a Telegram-first AI assistant running on Cloudflare Workers. Telegram is the primary user interface. A separate password-protected web admin panel remains available at `/admin-panel`.

The runtime uses TypeScript, Cloudflare Workers, D1, KV, Queues, Telegram Bot API, and static admin assets.

## 2. Current AI architecture

The current implementation provides an administrator-managed model catalog:

- Models are stored in D1 in `ai_models`.
- Users can select an enabled model that is marked user-selectable.
- Provider API keys are encrypted at rest using AES-GCM and `NYRA_MODEL_ENCRYPTION_KEY`.
- Admin APIs expose provider-key presence metadata only; actual keys are write-only.
- Cloudflare models use the native Workers AI binding through `env.AI.run()`.
- The built-in Groq Qwen model is the default configuration.
- Cloudflare Qwen is the specific fallback for eligible Groq HTTP 429 failures, and fallback must not occur after partial user-visible output.
- Cloudflare GLM may be configured as an additional built-in model according to the model registry.

Do not revert this architecture to the obsolete single centrally configured endpoint described in early PR #132 documents.

Do not reintroduce user-owned BYOK credentials, Anthropic Messages API, model route builders, token rotation, or cross-model routing beyond the explicitly implemented fallback.

## 3. Preserve

### Telegram experience

Preserve the core Telegram bot, onboarding, Persian/English messaging, inline interactions, private/group behavior, streaming responses, conversation context, memory controls, personalities, and supported tools.

### Web admin panel

Preserve the separate admin panel and its API/assets. Current capabilities include authentication, user and group administration, conversation history, model/provider administration, maintenance mode, and message sending. Extend existing functionality rather than replacing it with a new frontend framework without a demonstrated need.

### Operational architecture

Preserve D1, KV, Queues, webhook validation, per-conversation ordering, duplicate-update recovery, status endpoint, scheduled health/schema checks, and dead-letter queue handling.

## 4. Retired features

Do not reintroduce the retired Telegram Mini App, reminders, voice transcription, text-to-speech, schedules, proactive check-ins, Shared Service mode, user-owned provider credentials, Anthropic Messages API, or the former model-route management product.

Historical migrations remain immutable. New schema changes must use forward-only migrations.

## 5. Security and data boundaries

- Never expose API keys in browser responses, Telegram messages, logs, queue payloads, or commits.
- Keep provider credentials encrypted at rest.
- Validate untrusted Telegram and HTTP input.
- Use parameterized D1 statements.
- Preserve chat history, user profiles, memory, groups, and model settings.
- Treat destructive migrations as production-sensitive operations and verify their applied state before rollout.
- Never reset or wipe production D1 as part of routine development.

## 6. Admin panel direction

The admin panel should remain lightweight and static unless a framework is justified by concrete complexity.

Priorities for future improvement:

1. Persistent unread conversation inbox backed by D1.
2. Accurate dashboard metrics backed by real data.
3. Practical user and group management.
4. Safe model/provider management with write-only keys.
5. Durable broadcast campaign management using the existing broadcast module.
6. Useful operational diagnostics and maintenance controls.
7. Responsive, accessible, dark-first liquid-glass visual design.

Do not ship decorative controls without working backend behavior. Do not invent metrics or imply provider/queue health without evidence.

## 7. CI/CD and release policy

GitHub Actions must run typechecking, the complete test suite, and Wrangler dry-run for pull requests and relevant branch pushes.

Production deployment must depend on successful verification of the exact commit and must run only after a push to `main`. Pull requests and feature branches must never deploy production.

Production database migration safety must be considered separately from Worker deployment. A successful Worker deploy does not prove every D1 migration has been applied.

## 8. Documentation and acceptance

Keep `AGENTS.md`, this scope, the constitution, configuration docs, READMEs, and migration comments aligned with actual source behavior.

A feature is complete only when its backend behavior, UI, tests, documentation, security, and operational implications are addressed.
