# Nyra security and reliability audit

**Scope:** admin panel, custom model endpoints, webhook acceptance, D1 conversation ordering, Cloudflare Queue retries and dead-letter replay.

## Implemented controls

### Admin panel
- Sessions are random, stored in KV, expire after 12 hours, and use HttpOnly, Secure (on HTTPS), SameSite=Strict cookies.
- Login attempts are counted in D1 by a SHA-256 hash of the Cloudflare client IP, with a five-attempt rolling 60-second window. Old counters are cleaned up.
- Mutating API requests reject a mismatched Origin and cross-site Fetch Metadata; request bodies are bounded to 16 KiB.
- API responses are no-store. The panel does not expose stored provider API keys.

### Provider endpoints
- Custom endpoints require HTTPS; HTTP is limited to localhost development.
- Literal loopback, private, link-local and reserved IP ranges, local host suffixes, credentials, query strings, fragments and non-default ports are rejected.
- OpenAI-compatible requests use manual redirect handling and reject 3xx responses.
- Provider API keys are encrypted at rest with AES-GCM using NYRA_MODEL_ENCRYPTION_KEY.

**Residual limitation:** Workers-side URL validation cannot pin DNS resolution to a public IP. A hostname controlled by an attacker could theoretically change its DNS answer after validation. Custom endpoints are administrator-configured, but only use trusted provider hostnames; never configure a hostname that can be changed by an untrusted party or that resolves to internal infrastructure. A strict hostname allowlist or an egress proxy with DNS pinning is required to eliminate this class of risk completely.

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
- ADMIN_IDS is a Telegram numeric identifier, not an authentication secret, but it is private operator configuration and no longer lives in the tracked `wrangler.toml`. It must be set as a Cloudflare Worker secret (`wrangler secret put ADMIN_IDS`) before a deployment built from this code reaches production; deploying without the secret safely disables Telegram admin commands until it is set. Missing configuration fails closed (see `src/utils/admin.ts`).

## Remaining work
- Configure a trusted provider hostname allowlist or a DNS-pinning egress proxy if custom endpoint URLs must be considered hostile.
- Verify the production ADMIN_IDS Worker secret is set (and matches the previously deployed value) before merging/deploying the change that removes it from `wrangler.toml`; then confirm `/status` reports the expected admin count after deployment.
- Exercise long-running queue turns under real production load; the D1 heartbeat reduces lease expiry risk but cannot replace a production concurrency test.

## Code map and failure scenarios
- Admin mutation guard and 16 KiB bound: src/admin-panel/router.ts:68-87. Without the Origin/Fetch Metadata checks, a browser with an active admin cookie could be induced to submit a cross-site state-changing request; the body bound prevents oversized JSON from reaching handlers.
- Shared login throttle: src/admin-panel/router.ts:90-107. Isolate-local counters reset when Cloudflare creates another isolate; the D1 counter is shared across isolates and fails closed if its table is unavailable.
- Provider URL validation: src/providers/registry.ts:41-63, shared IP-literal check in src/utils/provider-url.ts. Literal private endpoints (including IPv4-mapped/6to4/Teredo/NAT64 IPv6 forms and trailing-dot local spellings) and local hostnames are rejected. DNS rebinding remains a residual risk because a Worker cannot pin the resolved address with this fetch path.
- Redirect handling: src/providers/openai.ts:48-52 and 122-126. A provider redirect could otherwise move an authenticated request to an unintended host; redirects are now manual and rejected.
- Webhook update deduplication: src/handlers/webhook.ts:153-160. Telegram retries the same update when acknowledgement is uncertain; the unique update_id prevents a second enqueue.
- Conversation lease heartbeat: src/index.ts:80-105 and 111-120. A long model turn could outlive the original five-minute lease and allow a second batch to enter the same chat; periodic renewal and lease-loss retry reduce this overlap risk.
- DLQ replay: src/dlq.ts:205-270. A row already marked status=2 in queue_pending_updates would previously be acknowledged as completed when replayed; replay now restores that ordering row before re-enqueue and uses a short-lived claim.
- Chat archive idempotency: src/db/chat-logs.ts:25-39 and migration 32 in src/db/schema.ts. Replayed or edited Telegram messages now update the same archive row rather than creating a second copy. Production preflight blocks migration if duplicate identities already exist.
- Schema bootstrap: src/handlers/status.ts:24-28. The health/status endpoint now returns 503 if a forward migration fails, allowing the deployment gate to detect a schema failure instead of reporting a false healthy state.
