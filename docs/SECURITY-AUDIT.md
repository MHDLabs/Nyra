# Nyra security and reliability audit

**Scope:** admin panel, custom model endpoints, webhook acceptance, D1 conversation ordering, Cloudflare Queue retries and dead-letter replay.

## Implemented controls

### Admin panel
- Sessions are random, stored in KV, expire after 12 hours, and use HttpOnly, Secure (on HTTPS), SameSite=Strict cookies.
- Login attempts are counted in D1 by a SHA-256 hash of the Cloudflare client IP, with a five-attempt rolling 60-second window. Old counters are cleaned up.
- Mutating API requests reject a mismatched Origin and cross-site Fetch Metadata; request bodies are bounded to 16 KiB.
- API responses are no-store. The panel does not expose stored provider API keys.
- Forbidden panel surfaces (model/provider/key management, maintenance, user profiles/memory/preferences, group settings, failed-update replay) are denied server-side with `forbidden_scope`, not merely hidden in the UI.

### Provider endpoints (fixed Groq architecture)
- There are no custom endpoints, no provider registry, and no model catalog at runtime. The only AI endpoint is the hardcoded Groq base URL (`https://api.groq.com/openai/v1`) with the fixed model `qwen/qwen3.8-27b`.
- `GROQ_API_KEYS` is a Worker secret only. Keys are parsed in Worker memory, never stored in D1/KV, never logged, and never returned to clients; the GroqKeyManager Durable Object persists only key indexes/fingerprints and health/cooldown state. Retained D1 catalog rows with old encrypted provider keys are ignored at runtime and must not be deleted until the data-retention/migration plan proves it safe (see `docs/DATA-RETENTION-MIGRATION-PLAN.md`).
- The `web_fetch` tool is DISABLED: arbitrary model-chosen URLs cannot be protected against DNS rebinding with Workers `fetch` (no DNS pinning). `web_search` fetches only hardcoded search-engine hosts.
- The shared SSRF literal-IP parser (IPv4/IPv6 special-purpose ranges) is retained as a literal check for the remaining URL handling paths.

**Residual limitation:** DNS rebinding remains unresolved in principle for any future URL-fetching capability. Workers-side URL validation cannot pin DNS resolution to a public IP. Do not re-enable `web_fetch` without an egress proxy with DNS pinning or a strict hostname allowlist.

### Webhook and queue
- Telegram webhook secrets are compared in constant time.
- update_id is durably deduplicated before queue acceptance.
- Archived chat messages use a unique chat/message/role identity; repeated delivery or manual replay updates the existing archive row instead of adding a duplicate.
- Per-conversation ordering uses a D1 lease; the lease is renewed between turns and by a 60-second heartbeat during long processing. Lost leases cause remaining messages to retry.
- Pending queue rows are cleaned after completion retention; queue retries remain bounded.
- DLQ persistence errors retry instead of being acknowledged and discarded.
- DLQ inserts are idempotent for nonzero update IDs. Manual replay uses an atomic short-lived claim and resets the original queue ordering row before re-enqueueing.

## Operational notes
- Migrations 29–32 add inbox cursors, shared login-rate-limit storage, the DLQ replay claim column and an idempotent chat archive index. The status endpoint now fails closed when schema bootstrap fails. CI checks for pre-existing duplicate chat identities before deployment, then confirms migrations 23–32 after Worker bootstrap.
- ADMIN_IDS is a Telegram numeric identifier, not an authentication secret. The architecture-reset branch removes its tracked value from `wrangler.toml`; the owner must set the equivalent Worker secret BEFORE deploying that branch, or admin commands will be disabled. Verify with `GET /status` after deploy. Do not remove it blindly.

## Remaining work
- Configure a trusted provider hostname allowlist or a DNS-pinning egress proxy if custom endpoint URLs must be considered hostile.
- Owner step: set the ADMIN_IDS Worker secret (and GROQ_API_KEYS) before deploying the architecture-reset branch; verify with GET /status.
- Exercise long-running queue turns under real production load; the D1 heartbeat reduces lease expiry risk but cannot replace a production concurrency test.

## Code map and failure scenarios
- Admin mutation guard and 16 KiB bound: src/admin-panel/router.ts:68-87. Without the Origin/Fetch Metadata checks, a browser with an active admin cookie could be induced to submit a cross-site state-changing request; the body bound prevents oversized JSON from reaching handlers.
- Shared login throttle: src/admin-panel/router.ts:90-107. Isolate-local counters reset when Cloudflare creates another isolate; the D1 counter is shared across isolates and fails closed if its table is unavailable.
- Provider URL validation: src/providers/registry.ts:41-76. Literal private endpoints and local hostnames are rejected. DNS rebinding remains a residual risk because a Worker cannot pin the resolved address with this fetch path.
- Redirect handling: src/providers/openai.ts:48-52 and 122-126. A provider redirect could otherwise move an authenticated request to an unintended host; redirects are now manual and rejected.
- Webhook update deduplication: src/handlers/webhook.ts:153-160. Telegram retries the same update when acknowledgement is uncertain; the unique update_id prevents a second enqueue.
- Conversation lease heartbeat: src/index.ts:80-105 and 111-120. A long model turn could outlive the original five-minute lease and allow a second batch to enter the same chat; periodic renewal and lease-loss retry reduce this overlap risk.
- DLQ replay: src/dlq.ts:205-270. A row already marked status=2 in queue_pending_updates would previously be acknowledged as completed when replayed; replay now restores that ordering row before re-enqueue and uses a short-lived claim.
- Chat archive idempotency: src/db/chat-logs.ts:25-39 and migration 32 in src/db/schema.ts. Replayed or edited Telegram messages now update the same archive row rather than creating a second copy. Production preflight blocks migration if duplicate identities already exist.
- Schema bootstrap: src/handlers/status.ts:24-28. The health/status endpoint now returns 503 if a forward migration fails, allowing the deployment gate to detect a schema failure instead of reporting a false healthy state.
