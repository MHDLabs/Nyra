# Nyra Constitution

**MHDLabs principle: Keep it simple.**

This constitution defines the current product and engineering principles for Nyra. It supersedes obsolete post-simplification statements that prohibited the model registry and per-user model selection.

**Status:** Approved project direction  
**Version:** 2.1.0  
**Ratified:** 2026-11-18  
**Last Amended:** 2026-11-29

## Core Principles

### I. Simplicity Over Feature Count

Prefer the smallest design that fully solves the problem. Avoid speculative abstractions, duplicate systems, unnecessary dependencies, and features without a clear user need.

### II. Telegram-First Product, Separate Admin Surface

Telegram is the primary user interface. Do not add or restore a Telegram Mini App.

The standalone web admin panel at `/admin-panel` is a separate, required operator surface. Preserve its Worker routes, API, static assets, and Cloudflare Assets binding.

### III. Server-Side Model Catalog

Nyra currently supports an administrator-managed model catalog, per-user model selection, encrypted provider API keys, and native Cloudflare Workers AI bindings.

- Provider credentials remain server-side and encrypted at rest where applicable.
- API keys are write-only in administrative APIs.
- Cloudflare models use the native `env.AI.run()` binding.
- Preserve the configured Groq primary model and the specifically intended Cloudflare fallback for eligible HTTP 429 failures.
- Do not change fallback semantics after partial user-visible output.
- Do not reintroduce retired Mini App, BYOK user-owned provider credentials, Anthropic Messages API, or route-builder features.

The model catalog is an operator-managed capability, not permission to add arbitrary provider complexity.

### IV. Preserve User Data

Preserve conversations, chat archives, user memories, profiles, group settings, admin records, model configuration, and useful usage data.

Use forward-only, versioned migrations. Remove only state belonging to explicitly retired features. Never reset a production database or perform destructive production operations during implementation.

### V. Secure by Default

Keep secrets in Cloudflare Worker secrets or private environment configuration. Never expose provider keys through Telegram, the web UI, logs, queue payloads, or API responses.

Validate Telegram and HTTP input at boundaries. Retain webhook authentication, admin authorization, secret redaction, and appropriate rate limits.

### VI. Keep the Runtime Lean

Keep Cloudflare Workers, D1, KV, Queues, and the static admin panel where they provide real value. Preserve webhook processing, status reporting, operational recovery, and the DLQ.

Do not restore retired reminders, voice transcription, speech generation, Mini App APIs/assets, schedules, or proactive check-ins.

### VII. Verify Before Merge and Deploy

Every behavior change requires focused regression tests. Migrations require tests proving retained user data survives.

GitHub Actions must verify the exact commit before production deployment. Pull requests and feature branches must never deploy production. Never bypass required checks.

### VIII. Maintain Accurate Documentation

Source code, configuration, migrations, and tests define actual behavior. Keep product scope, agent instructions, constitution, READMEs, and configuration docs aligned with the implemented architecture.

Historical documents must clearly identify historical decisions and must not present obsolete architecture as current policy.

## Development Workflow

- Read `docs/PRODUCT-SCOPE.md` before implementation.
- Use one coherent branch and pull request.
- Branch from latest `main`; do not push directly to `main`.
- Never force-push or rewrite published history.
- Production deployment occurs only through the verification-gated GitHub Actions workflow.
- Keep technical documentation, code comments, issues, PRs, and commits in English; keep the Persian README in Persian.
- Prefer existing utilities and patterns. Add dependencies only when a clear need is demonstrated.

## Governance

Amendments must update the version, rationale, and amendment date. Product scope and architecture changes must be reflected in this constitution and the current product documentation.
