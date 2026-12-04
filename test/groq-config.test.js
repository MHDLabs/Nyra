import { test } from "node:test";
import assert from "node:assert/strict";
import {
  GROQ_PROVIDER,
  GROQ_MODEL_ID,
  GROQ_BASE_URL,
  GROQ_CHAT_COMPLETIONS_URL,
  GROQ_MAX_INPUT_IMAGES,
  parseGroqApiKeys,
  tryParseGroqApiKeys,
  fingerprintKeySet,
  redactGroqKeys,
  GroqConfigError,
} from "../src/groq/config.js";
import { notifyAdminOnError } from "../src/ai.js";

const KEY_A = "gsk_test_key_aaaaaaaaaaaaaaaaaaaa";
const KEY_B = "gsk_test_key_bbbbbbbbbbbbbbbbbbbb";

test("fixed Groq identity is hardcoded and cannot be configured from env", () => {
  assert.equal(GROQ_PROVIDER, "groq");
  assert.equal(GROQ_MODEL_ID, "qwen/qwen3.8-27b");
  assert.equal(GROQ_BASE_URL, "https://api.groq.com/openai/v1");
  assert.equal(GROQ_CHAT_COMPLETIONS_URL, "https://api.groq.com/openai/v1/chat/completions");
  assert.equal(GROQ_MAX_INPUT_IMAGES, 3);
});

test("parseGroqApiKeys accepts comma- and newline-delimited keys, trims, discards empties", () => {
  assert.deepEqual(parseGroqApiKeys(KEY_A + "," + KEY_B), [KEY_A, KEY_B]);
  assert.deepEqual(parseGroqApiKeys("  " + KEY_A + "\n\n" + KEY_B + "\n"), [KEY_A, KEY_B]);
  assert.deepEqual(parseGroqApiKeys(KEY_A), [KEY_A]);
});

test("parseGroqApiKeys rejects missing, empty and malformed entries safely", () => {
  assert.throws(() => parseGroqApiKeys(""), GroqConfigError);
  assert.throws(() => parseGroqApiKeys("   "), GroqConfigError);
  assert.throws(() => parseGroqApiKeys(undefined), GroqConfigError);
  assert.throws(() => parseGroqApiKeys("short"), GroqConfigError);
  // A malformed entry rejects the whole configuration instead of
  // silently shrinking the key set.
  assert.throws(() => parseGroqApiKeys(KEY_A + ",bad"), GroqConfigError);
  assert.throws(() => parseGroqApiKeys(KEY_A + ",has space inside key value xx"), GroqConfigError);
  assert.equal(tryParseGroqApiKeys("bad"), null);
  assert.deepEqual(tryParseGroqApiKeys(KEY_A), [KEY_A]);
});

test("fingerprintKeySet is stable, order-sensitive, and leaks no key material", async () => {
  const a = await fingerprintKeySet([KEY_A, KEY_B]);
  const b = await fingerprintKeySet([KEY_A, KEY_B]);
  const c = await fingerprintKeySet([KEY_B, KEY_A]);
  const d = await fingerprintKeySet([KEY_A]);
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.notEqual(a, d);
  assert.ok(!a.includes("gsk_"), "fingerprint must not contain key material");
  assert.ok(!a.includes(KEY_A.slice(4, 12)));
});

test("redactGroqKeys removes configured keys and any gsk_ bearer material", () => {
  const text = "failed with " + KEY_A + " and Authorization: Bearer " + KEY_B + " and gsk_stray_key_1234567890 end";
  const redacted = redactGroqKeys(text, [KEY_A, KEY_B]);
  assert.ok(!redacted.includes(KEY_A));
  assert.ok(!redacted.includes(KEY_B));
  assert.ok(!redacted.includes("gsk_stray_key_1234567890"));
  assert.match(redacted, /\[REDACTED\]/);
});

test("admin error notifications never contain Groq key material", async () => {
  const sent = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    sent.push({ url: String(url), body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ ok: true, result: { message_id: sent.length } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  try {
    const env = {
      ADMIN_IDS: "123456",
      TELEGRAM_BOT_TOKEN: "fake-token-for-tests",
      GROQ_API_KEYS: KEY_A,
      KV: { async get() { return null; }, async put() { return true; } },
    };
    await notifyAdminOnError(env, {
      category: "rate_limited",
      attempts: 2,
      raw_error: "Groq rejected key " + KEY_A + " with 429",
      user_id: 42,
      chat_id: 100,
    });
    assert.ok(sent.length >= 1, "an admin alert must be sent");
    const payload = JSON.stringify(sent);
    assert.ok(!payload.includes(KEY_A), "key material must not reach Telegram");
    assert.ok(!payload.includes("gsk_test_key"));
    assert.match(sent[0].body.text, /qwen\/qwen3\.8-27b/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
