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
- Migrations 29–31 add inbox cursors, shared login-rate-limit storage and the DLQ replay claim column. The status endpoint now fails closed when schema bootstrap fails. CI confirms the new migration range after deployment.
- ADMIN_IDS is a public Telegram numeric identifier in the current Wrangler vars, not an authentication secret. Moving it out of the public repository requires first setting the equivalent Cloudflare Worker secret/variable; removing it from Wrangler before that would disable Telegram admin commands. Do not remove it blindly.

## Remaining work
- Configure a trusted provider hostname allowlist or a DNS-pinning egress proxy if custom endpoint URLs must be considered hostile.
- Move ADMIN_IDS to a Cloudflare-managed secret/variable after verifying the production value is present there.
- Exercise long-running queue turns under real production load; the D1 heartbeat reduces lease expiry risk but cannot replace a production concurrency test.
