# Nyra improvement roadmap

## P0 — Repository and deployment hygiene
- [x] Align package binding metadata, development variables, Wrangler comments and current multi-model architecture.
- [x] Consolidate CI and production deployment behind the exact verified commit.
- [x] Preserve the destructive migration 23 preflight and add post-bootstrap confirmation for migrations 23–31.

## P1 — Persistent inbox
- [x] Add forward-only D1 read-cursor migration.
- [x] Add authenticated list, search, unread counts and conversation history endpoints.
- [x] Mark read only on explicit open; update cursors monotonically from loaded inbound messages.
- [x] Cover private/group isolation, concurrent arrivals, monotonic updates and persistent schema in tests.
- [x] Add inbox UI with older-message pagination.

## P1 — Admin operations panel
- [x] Dark-first Obsidian/liquid-glass design, responsive RTL layout, focus states and reduced-motion support.
- [x] Remove remote font dependency.
- [x] Add dashboard metrics from live D1 counts, without fabricated values.
- [x] Keep user controls and add group activation controls.
- [x] Replace synchronous 50-recipient broadcast with durable campaigns, preview, start, pause, resume and cancel.
- [x] Add failed-update diagnostics and replay controls.

## P1 — Security and reliability hardening
- [x] Move login throttling to D1 with hashed client identifiers and rolling windows.
- [x] Enforce same-origin mutation checks and 16 KiB request-body bounds.
- [x] Reject private/local provider IPs, non-HTTPS destinations and redirects.
- [x] Retry DLQ persistence failures instead of acknowledging and dropping the failed message.
- [x] Make manual DLQ replay claimable and restore the queue ordering row before re-enqueue.
- [x] Add periodic D1 lease heartbeats, per-turn renewal, retry-on-lease-loss, and pending-update cleanup review.
- [ ] Close the DNS-rebinding gap for custom provider hostnames; Worker-side URL checks cannot prove the resolved IP stays public.
- [ ] Review public ADMIN_IDS configuration privacy and migrate it without risking production admin lockout.

## P2 — Release gate
- [x] Typecheck, full test suite and Wrangler dry-run pass on GitHub Actions.
- [ ] Review the final diff and verify the production D1 migrations after deployment.
- [ ] Merge only after all required checks and review findings are resolved.
- [ ] Remove temporary branches and confirm only main remains.

## Acceptance evidence
Every completed implementation item has a commit, test result or workflow run. The remaining security items are explicit blockers, not silently marked complete.
