# Agent Guide

Instructions for Pi and other automated coding agents working in Nyra.

## Product direction

Nyra is a Telegram-first AI assistant on Cloudflare Workers, maintained by MHDLabs.

**Keep it simple.** Prefer the smallest complete change. Avoid speculative abstractions, unnecessary dependencies, duplicate configuration, and unrelated refactors.

Read [docs/PRODUCT-SCOPE.md](docs/PRODUCT-SCOPE.md) before product work.

## Product boundaries

- Telegram is the primary user interface. Do not add a Telegram Mini App.
- The standalone web admin panel at `/admin-panel` must remain.
- Preserve the current administrator-managed AI model catalog, per-user model selection, encrypted provider API keys, native Cloudflare Workers AI binding, and documented Groq-to-Cloudflare HTTP 429 fallback behavior.
- Do not silently revert the project to the retired single-model architecture.
- Do not reintroduce retired reminders, voice transcription, text-to-speech, Mini App, or legacy route-management features.
- Preserve conversations, memory, profiles, groups, model settings, and operational data.

## Important paths

| Path | Role |
| --- | --- |
| `src/` | Cloudflare Worker application |
| `src/admin-panel/` | Web admin API |
| `public/admin-panel/` | Web admin static assets |
| `src/db/` | D1 repositories and migrations |
| `src/providers/` | AI model/provider registry |
| `test/` | Node test suites |
| `docs/PRODUCT-SCOPE.md` | Current product scope |

## Development and Git workflow

- Node.js 22. Check `package.json` before using unfamiliar scripts.
- Work from the latest `main` on one focused branch and use a pull request.
- Never push directly to `main`, force-push, or rewrite published history.
- Keep technical documentation, issues, PRs, and commits in English; keep `README.fa.md` in Persian.
- Do not add dependencies without a demonstrated need.
- Do not weaken or delete tests to make CI pass.
- Production deployment must be gated by successful CI verification of the exact commit.
- Do not manually deploy or mutate production resources unless explicitly authorized.

## Data and migrations

- Preserve chats, message history, user profiles, memory, groups, and admin records.
- Use forward-only, versioned migrations. Never edit historical migration definitions.
- Never reset D1, wipe production data, or change production secrets as a shortcut.
- Inspect migration state before production rollout, especially when a migration is destructive.
- Never log, return, or commit API keys or other secrets.

## Security and testing

- Validate untrusted Telegram updates and HTTP input at boundaries.
- Use parameterized D1 statements and existing redaction helpers.
- Add focused regression tests for changed behavior.
- CI is the source of automated verification: typechecks, full tests, and Wrangler dry-run must pass in GitHub Actions before merge.
- Local test execution is optional and must respect the maintainer's explicit workflow constraints.
