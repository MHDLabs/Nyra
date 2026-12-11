# Nyra security and reliability audit

**Scope:** fixed Groq provider boundary, admin-panel authentication and authorization, webhook acceptance, D1 conversation ordering, Cloudflare Queue retries and dead-letter replay.

## Implemented controls

### Admin panel
- Sessions are random, stored in KV, expire after 12 hours, and use HttpOnly, Secure (on HTTPS), SameSite=Strict cookies.
- Login attempts are counted in D1 under a SHA-256 hash of `CF-Connecting-IP`. The counter allows five attempts in a 60-second window anchored to the first attempt; the next attempt is rejected until that window expires. The limit is shared across Worker isolates and fails closed if schema/storage is unavailable.
- Mutating API requests reject a mismatched Origin and cross-site Fetch Metadata; request bodies are bounded to 16 KiB.
- API responses are no-store. The panel does not expose stored provider API keys.
- Forbidden panel surfaces (model/provider/key management, maintenance, user profiles/memory/preferences, group settings, failed-update replay) are denied server-side with `forbidden_scope`, not merely hidden in the UI.

### Provider endpoints (fixed Groq architecture)
- There are no custom endpoints, no provider registry, and no model catalog at runtime. The only AI endpoint is the hardcoded Groq base URL (`https://api.groq.com/openai/v1`) with the fixed model `qwen/qwen3.8-27b`.
- `GROQ_API_KEYS` is a Worker secret only. Keys are parsed in Worker memory, never stored in D1/KV, never logged, and never returned to clients; the GroqKeyManager Durable Object persists only key indexes/fingerprints and health/cooldown state. Retained D1 catalog rows with old encrypted provider keys are ignored at runtime and must not be deleted until the data-retention/migration plan proves it safe (see `docs/DATA-RETENTION-MIGRATION-PLAN.md`).
- The `web_fetch` tool is DISABLED: arbitrary model-chosen URLs cannot be protected against DNS rebinding with Workers `fetch` (no DNS pinning). `web_search` fetches only hardcoded search-engine hosts.
- `src/utils/provider-url.ts` retains an IPv4/IPv6 public-address classifier covered by `test/ip-address.test.js`, but the helper is not wired into an active custom-provider URL flow. It is not a DNS-pinning control and must not be presented as protection for arbitrary URL fetching.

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
- Admin mutation guard and 16 KiB request-body cap: `src/admin-panel/router.ts`. State-changing panel requests reject a mismatched Origin or `Sec-Fetch-Site: cross-site`; the body is counted while reading, not only trusted from Content-Length.
- Shared login throttle: `src/admin-panel/router.ts` and the `admin_login_limits` schema. The key is a SHA-256 digest of `CF-Connecting-IP`; the five-attempt counter is a 60-second window anchored to its first attempt. The D1 check fails closed if schema/storage is unavailable.
- Admin sessions and password checks: `src/admin-panel/auth.ts`. Session tokens are 32 random bytes, stored as KV keys with a 12-hour TTL; cookies are HttpOnly and SameSite=Strict, Secure on HTTPS. Password comparison uses the constant-time helper.
- Fixed provider destination: `src/groq/config.ts` and `src/groq/adapter.ts`. Runtime AI requests use the hardcoded Groq Chat Completions URL and fixed model; no custom provider URL is accepted by the adapter. The adapter does not set an explicit `redirect` mode, so do not claim that provider redirects are manually rejected.
- URL-fetch capability boundary: `src/tools.ts` does not register `web_fetch`; `src/websearch.ts` sends initial searches to fixed DuckDuckGo and Bing endpoints (using the Fetch API's default redirect behavior) and returns result URLs as data without fetching those result pages itself. `src/utils/provider-url.ts` contains a tested literal-IP classifier, but it is not an active custom-endpoint egress guard and does not pin DNS.
- Webhook authentication and update acceptance: `src/handlers/webhook.ts`, `src/crypto.ts`, and `src/utils/encoding.ts`. The Telegram secret is compared in constant time; updates are deduplicated in D1 before enqueue, and failed queue acceptance returns a retryable response while releasing the dedup state where needed.
- Conversation lease heartbeat: `src/index.ts`. A D1 conversation lock uses a five-minute lease, renewed between turns and by a 60-second heartbeat during long processing; lease loss triggers retries rather than allowing later turns to overtake.
- DLQ replay: `src/dlq.ts`. Replay uses a short-lived claim, resets the original queue-order row before re-enqueueing, and restores the pending row if enqueue fails.
- Chat archive idempotency: `src/db/chat-logs.ts` and migration 32 in `src/db/schema.ts`. Replayed or edited Telegram messages upsert the same `(chat_id, message_id, role)` row.
- Schema bootstrap: `src/handlers/status.ts`. `/status` returns 503 when schema bootstrap fails.

**Operational documentation mismatch:** `docs/CONFIGURATION.md` and `wrangler.toml` require `ADMIN_IDS` as a Worker secret, but the current `/status` diagnostic text in `src/handlers/status.ts` still tells the operator to set it in `wrangler.toml [vars]`. Follow the secret-based configuration; the diagnostic wording is stale and should be corrected in a separate code/UI change.
