# Nyra Improvement Roadmap

**Updated:** 2026-11-29  
**Working branch:** `feat/nyra-reliability-admin-overhaul`  
**Principle:** Keep it simple.

A checked item requires code, tests, or workflow evidence. A successful Worker deployment is not proof that production D1 migrations were applied.

## P0 — Release safety

- [x] Consolidate verification and production deployment into one workflow.
- [x] Gate production deployment on successful verification.
- [x] Restrict production deployment to pushes to `main`.
- [x] Deploy the exact verified commit.
- [x] Prevent cancellation of an active production deployment.
- [ ] Verify PR checks and post-merge deployment through GitHub Actions.
- [ ] Inspect production D1 migration history read-only before migration-dependent rollout.
- [ ] Confirm destructive migration 23 is safely applied or block migration-dependent release.

## P1 — Documentation correctness

- [x] Align agent guidance with the current model registry.
- [x] Amend the constitution to version 2.1.0.
- [x] Align product scope with the current multi-model architecture.
- [ ] Align `package.json` binding metadata and `.dev.vars.example`.
- [ ] Reconcile Wrangler comments, administrator configuration privacy, and queue retry comments.

## P1 — Backend security and reliability

- [ ] Review admin login rate limiting across Cloudflare isolates.
- [ ] Review CSRF/origin protection and request-size limits.
- [ ] Review custom provider URL validation, redirects, and SSRF boundaries.
- [ ] Review webhook archival and duplicate message logging.
- [ ] Review queue leases, retries, pending update cleanup, and DLQ recovery.
- [ ] Reconcile configured 10 queue retries with stale 3-retry comment.
- [ ] Add focused regression tests for confirmed defects.

## P1 — Persistent unread inbox

- [ ] Design a forward-only D1 read-cursor migration after inspecting schema and retention semantics.
- [ ] Add authenticated inbox list/search/unread-count endpoints.
- [ ] Validate read cursors against actual inbound messages.
- [ ] Ensure cursors are monotonic and newly arriving messages remain unread.
- [ ] Add regression coverage for races, groups, private chats, pagination, and persistence.
- [ ] Add inbox UI with explicit open-to-read behavior.

## P1 — Admin panel redesign and workflows

- [ ] Redesign the static panel with dark-first liquid glass styling.
- [ ] Remove remote font/CDN runtime dependencies.
- [ ] Improve responsive layout, RTL, accessibility, focus, and reduced-motion support.
- [ ] Add dashboard metrics only where reliable source data exists.
- [ ] Improve user and group workflows.
- [ ] Integrate durable broadcast campaigns instead of the synchronous 50-recipient shortcut.
- [ ] Add safe operational diagnostics without fabricated queue/provider metrics.

## P2 — Final hardening and release

- [ ] Run typechecks, tests, and Wrangler dry-run through GitHub Actions.
- [ ] Review the complete PR diff and resolve confirmed high-severity findings.
- [ ] Verify deployment SHA and production migration status separately.
- [ ] Merge only after required checks pass.
- [ ] Delete the temporary branch and confirm only `main` remains.
- [ ] Verify a clean working tree and report blockers honestly.

## Acceptance evidence

Every completed implementation item must have a commit, code location, test result, or workflow link. Items requiring production credentials or live D1 inspection remain incomplete until evidence exists.
