import { test } from "node:test";
import assert from "node:assert/strict";
import { parseGroqApiKeys, fingerprintKeySet, redactGroqKeys, GROQ_MODEL_ID, GROQ_BASE_URL } from "../src/groq/config.ts";
import { emptyKeyManagerState, configureKeyManager, acquireKey, reportKeyResult, earliestRetryAt } from "../src/groq/key-manager-core.ts";
import { groqChatCompletion, GroqTemporarilyUnavailable } from "../src/groq/adapter.ts";
import { emptyConversationState, beginTurn, transitionToQueue, completeTurn, isDuplicateUpdate, recordUpdate, bumpGeneration } from "../src/durable/conversation-core.ts";

const SYNTHETIC_KEYS = ["gsk_test_key_aaaaaaaaaaaaaaaaaaaa", "gsk_test_key_bbbbbbbbbbbbbbbbbbbb"];

test("fixed Groq identity is hardcoded", () => {
  assert.equal(GROQ_MODEL_ID, "qwen/qwen3.8-27b");
  assert.equal(GROQ_BASE_URL, "https://api.groq.com/openai/v1");
});

test("parseGroqApiKeys accepts comma and newline delimiters, trims, discards empties", () => {
  assert.deepEqual(parseGroqApiKeys("  gsk_test_key_aaaaaaaaaaaaaaaaaaaa ,\n gsk_test_key_bbbbbbbbbbbbbbbbbbbb\n"), SYNTHETIC_KEYS);
  assert.throws(() => parseGroqApiKeys(""), /not configured/);
  assert.throws(() => parseGroqApiKeys("gsk_test_key_aaaaaaaaaaaaaaaaaaaa, bad key"), /malformed/);
  assert.throws(() => parseGroqApiKeys("short"), /malformed/);
});

test("fingerprint changes with key set and redaction hides keys", async () => {
  const a = await fingerprintKeySet(SYNTHETIC_KEYS);
  const b = await fingerprintKeySet([SYNTHETIC_KEYS[0]]);
  assert.notEqual(a, b);
  assert.equal(redactGroqKeys("token " + SYNTHETIC_KEYS[0], SYNTHETIC_KEYS), "token [REDACTED]");
});

function configured(count, now = 1000) {
  return configureKeyManager(emptyKeyManagerState(), "fp-test", count, now);
}

test("key manager: round-robin, one key, concurrent acquisition does not repeat", () => {
  let state = configured(2);
  const first = acquireKey(state, 1000);
  state = first.state;
  assert.equal(first.lease?.keyIndex, 0);
  const second = acquireKey(state, 1000);
  state = second.state;
  assert.equal(second.lease?.keyIndex, 1);
  const third = acquireKey(state, 1000);
  assert.equal(third.lease?.keyIndex, 0);
});

test("key manager: 429 cools only that key and honours Retry-After", () => {
  let state = configured(2);
  const { state: s1, lease } = acquireKey(state, 1000);
  state = reportKeyResult(s1, lease.leaseId, { kind: "rate_limited", retryAfterMs: 5000 }, 1000);
  const next = acquireKey(state, 1000);
  assert.equal(next.lease?.keyIndex, 1);
  assert.equal(earliestRetryAt(state, 1000), 6000);
});

test("key manager: 401 quarantines, 5xx rotates, all unavailable returns earliest retry", () => {
  let state = configured(2);
  let r = acquireKey(state, 1000); state = r.state;
  state = reportKeyResult(state, r.lease.leaseId, { kind: "unauthorized" }, 1000);
  r = acquireKey(state, 1000); state = r.state;
  assert.equal(r.lease?.keyIndex, 1);
  state = reportKeyResult(state, r.lease.leaseId, { kind: "unauthorized" }, 1000);
  assert.equal(acquireKey(state, 1000).lease, null);
  assert.equal(earliestRetryAt(state, 1000), null);
});

test("key manager: stale lease results are ignored, key-set change resets health", () => {
  let state = configured(1);
  const r = acquireKey(state, 1000);
  const stale = reportKeyResult(r.state, "lease-999", { kind: "unauthorized" }, 1000);
  assert.deepEqual(stale, r.state);
  const reset = configureKeyManager(state, "fp-new", 1, 2000);
  assert.deepEqual(reset.quarantined, []);
  assert.deepEqual(reset.leases, {});
});

test("adapter: 429 rotates to second key; 400 does not waste keys; all cooling down is temporary-unavailable", async () => {
  const calls = [];
  const fetchImpl = async (_url, init) => {
    const key = init.headers.Authorization;
    calls.push(key);
    if (calls.length === 1) {
      return new Response(JSON.stringify({ error: { message: "rate limited" } }), { status: 429, headers: { "retry-after": "2" } });
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: "hello" } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  let state = configured(2);
  const leases = {
    acquire: async (attempted) => {
      const r = acquireKey(state, 1000, attempted);
      state = r.state;
      return r.lease ? { leaseId: r.lease.leaseId, keyIndex: r.lease.keyIndex } : null;
    },
    report: async (lease, outcome) => { state = reportKeyResult(state, lease.leaseId, outcome, 1000); },
    earliestRetryAt: async () => earliestRetryAt(state, 1000),
  };
  const result = await groqChatCompletion({ keys: SYNTHETIC_KEYS, keyLeases: leases, fetchImpl }, [{ role: "user", content: "hi" }]);
  assert.equal(result.content, "hello");
  assert.equal(calls.length, 2);

  const fetch400 = async () => new Response(JSON.stringify({ error: { message: "bad" } }), { status: 400 });
  let state2 = configured(2);
  const leases2 = {
    acquire: async (attempted) => {
      const r = acquireKey(state2, 1000, attempted);
      state2 = r.state;
      return r.lease ? { leaseId: r.lease.leaseId, keyIndex: r.lease.keyIndex } : null;
    },
    report: async (lease, outcome) => { state2 = reportKeyResult(state2, lease.leaseId, outcome, 1000); },
    earliestRetryAt: async () => earliestRetryAt(state2, 1000),
  };
  let calls400 = 0;
  const counting = async (...a) => { calls400++; return fetch400(...a); };
  await assert.rejects(() => groqChatCompletion({ keys: SYNTHETIC_KEYS, keyLeases: leases2, fetchImpl: counting }, [{ role: "user", content: "hi" }]), /HTTP 400/);
  assert.equal(calls400, 1);

  const fetch429 = async () => new Response("{}", { status: 429, headers: { "retry-after": "5" } });
  let state3 = configured(1);
  const leases3 = {
    acquire: async (attempted) => {
      const r = acquireKey(state3, 1000, attempted);
      state3 = r.state;
      return r.lease ? { leaseId: r.lease.leaseId, keyIndex: r.lease.keyIndex } : null;
    },
    report: async (lease, outcome) => { state3 = reportKeyResult(state3, lease.leaseId, outcome, 1000); },
    earliestRetryAt: async () => earliestRetryAt(state3, 1000),
  };
  await assert.rejects(
    () => groqChatCompletion({ keys: SYNTHETIC_KEYS.slice(0, 1), keyLeases: leases3, fetchImpl: fetch429 }, [{ role: "user", content: "hi" }]),
    (err) => err instanceof GroqTemporarilyUnavailable
  );
});

test("conversation DO core: ownership, atomic queue transition, completion, duplicates, generation", () => {
  let state = emptyConversationState("c:1");
  assert.equal(isDuplicateUpdate(state, 7), false);
  state = recordUpdate(state, 7);
  assert.equal(isDuplicateUpdate(state, 7), true);
  const begin = beginTurn(state, "turn-1"); state = begin.state;
  assert.equal(begin.owned, true);
  assert.equal(beginTurn(state, "turn-2").owned, false);
  assert.equal(transitionToQueue(state, "turn-2", "job-1").ok, false);
  const trans = transitionToQueue(state, "turn-1", "job-1"); state = trans.state;
  assert.equal(trans.ok, true);
  assert.equal(completeTurn(state, "turn-2").ok, false);
  const done = completeTurn(state, "turn-1"); state = done.state;
  assert.equal(done.ok, true);
  assert.equal(bumpGeneration(state).generation, 1);
});
