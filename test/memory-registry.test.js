import { test } from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { consolidateChatSummary, consolidateMemory } from "../src/memory.js";
import { setModelApiKey } from "../src/providers/registry.js";

if (!globalThis.crypto) Object.defineProperty(globalThis, "crypto", { value: webcrypto });

// Regression tests for the split AI configuration: memory consolidation and
// group summaries must use the D1 model registry (the same source of truth
// as normal conversations), not the legacy AI_MODEL/AI_API_KEY environment
// variables. With AI_MODEL empty and no AI_API_KEY set, both operations
// must still reach the catalog-configured Groq model, and a provider
// failure must leave stored memory/summaries untouched.

const GROQ_KEY = "groq-test-key-for-memory-registry";

function registryEnv(withFallback) {
  const rows = [{
    id: "groq_qwen38", label: "Groq Qwen", provider: "groq", model: "qwen/qwen3.8-27b",
    base_url: "https://api.groq.com/openai/v1", encrypted_api_key: null, key_iv: null,
    enabled: 1, user_selectable: 1, fallback_only: 0, is_default: 1, supports_vision: 0
  }];
  if (withFallback) {
    rows.push({
      id: "cloudflare_qwen38", label: "Cloudflare Qwen", provider: "cloudflare",
      model: "@cf/qwen/qwen3.8-27b", base_url: "", encrypted_api_key: null, key_iv: null,
      enabled: 1, user_selectable: 0, fallback_only: 1, is_default: 0, supports_vision: 0
    });
  }
  const updates = [];
  const env = {
    ADMIN_IDS: "123",
    AI_MODEL: "",
    NYRA_MODEL_ENCRYPTION_KEY: "test-encryption-key-that-is-at-least-32-characters-long",
    DB: {
      prepare(sql) {
        let args = [];
        return {
          bind(...values) { args = values; return this; },
          async all() {
            if (sql.includes("FROM ai_models")) return { results: rows };
            return { results: [] };
          },
          async first() {
            if (sql.includes("SELECT selected_model_id FROM users")) return { selected_model_id: null };
            if (sql.includes("FROM ai_models")) return rows.find((row) => row.id === args[0]) || null;
            return null;
          },
          async run() {
            updates.push({ sql, args: [...args] });
            if (sql.includes("UPDATE ai_models SET encrypted_api_key")) {
              const row = rows.find((item) => item.id === args[3]);
              if (row) { row.encrypted_api_key = args[0]; row.key_iv = args[1]; }
              return { meta: { changes: 1 } };
            }
            return { meta: { changes: 1 } };
          }
        };
      }
    }
  };
  return { env, rows, updates };
}

async function configuredEnv(withFallback) {
  const built = registryEnv(withFallback);
  await setModelApiKey(built.env, "groq_qwen38", GROQ_KEY);
  return built;
}

function stubFetch(t, handler) {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = handler;
}

test("group summary uses the catalog Groq model with an empty legacy AI_MODEL", async (t) => {
  const { env, updates } = await configuredEnv(false);
  const requests = [];
  stubFetch(t, async (url, options) => {
    requests.push({ url: String(url), body: JSON.parse(options.body), authorization: options.headers.Authorization });
    return new Response(JSON.stringify({
      choices: [{ message: { content: "The group is discussing the project launch." } }]
    }), { headers: { "content-type": "application/json" } });
  });

  await consolidateChatSummary(
    env,
    { chat_id: -1001, summary: "Old context" },
    42,
    [{ role: "user", content: "Let's discuss the project launch." }],
    { user: "Let's discuss the project launch.", assistant: "Sounds good." }
  );

  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "https://api.groq.com/openai/v1/chat/completions");
  assert.equal(requests[0].body.model, "qwen/qwen3.8-27b");
  assert.equal(requests[0].authorization, "Bearer " + GROQ_KEY);
  const summaryUpdates = updates.filter((update) => update.sql.includes("UPDATE chats SET summary"));
  assert.equal(summaryUpdates.length, 1);
  assert.equal(summaryUpdates[0].args[0], "The group is discussing the project launch.");
  assert.equal(summaryUpdates[0].args[2], -1001);
});

test("memory consolidation uses the catalog Groq model with an empty legacy AI_MODEL", async (t) => {
  const { env, updates } = await configuredEnv(false);
  stubFetch(t, async () => new Response(JSON.stringify({
    choices: [{ message: { content: JSON.stringify({ preferred_name: "Ali", interests: ["hiking"] }) } }]
  }), { headers: { "content-type": "application/json" } }));

  await consolidateMemory(
    env,
    { telegram_id: 42, memory_data: "{}", memory_mode: "normal", is_group: false },
    [{ role: "user", content: "I like hiking." }],
    { user: "I like hiking.", assistant: "Great." }
  );

  const memoryUpdates = updates.filter((update) => update.sql.includes("UPDATE users SET memory_data"));
  assert.equal(memoryUpdates.length, 1);
  const saved = JSON.parse(memoryUpdates[0].args[0]);
  assert.equal(saved.preferred_name, "Ali");
  assert.deepEqual(saved.interests, ["hiking"]);
});

test("a provider failure leaves the stored group summary untouched", async (t) => {
  const { env, updates } = await configuredEnv(false);
  const requests = [];
  stubFetch(t, async (url) => {
    requests.push(String(url));
    return new Response(JSON.stringify({ error: { message: "provider exploded" } }), {
      status: 500, headers: { "content-type": "application/json" }
    });
  });

  await consolidateChatSummary(
    env,
    { chat_id: -1001, summary: "Old context" },
    42,
    [{ role: "user", content: "hello" }],
    { user: "hello", assistant: "hi" }
  );

  assert.equal(requests.length, 1);
  assert.equal(updates.filter((update) => update.sql.includes("UPDATE chats SET summary")).length, 0);
});

test("a provider failure leaves stored memory untouched", async (t) => {
  const { env, updates } = await configuredEnv(false);
  stubFetch(t, async () => new Response(JSON.stringify({ error: { message: "provider exploded" } }), {
    status: 500, headers: { "content-type": "application/json" }
  }));

  await consolidateMemory(
    env,
    { telegram_id: 42, memory_data: '{"preferred_name":"Sara"}', memory_mode: "normal", is_group: false },
    [{ role: "user", content: "hello" }],
    { user: "hello", assistant: "hi" }
  );

  assert.equal(updates.filter((update) => update.sql.includes("UPDATE users SET memory_data")).length, 0);
});

test("group summary falls back to Cloudflare Qwen on a Groq 429", async (t) => {
  const { env, updates } = await configuredEnv(true);
  const encoder = new TextEncoder();
  env.AI = {
    run: async () => ({
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode('data: {"response":"Fallback group summary."}\n\n'));
          controller.close();
        }
      })
    })
  };
  const requests = [];
  stubFetch(t, async (url) => {
    requests.push(String(url));
    return new Response(JSON.stringify({ error: { message: "rate limit", code: "rate_limit_exceeded" } }), {
      status: 429, headers: { "content-type": "application/json" }
    });
  });

  await consolidateChatSummary(
    env,
    { chat_id: -1001, summary: "Old context" },
    42,
    [{ role: "user", content: "hello" }],
    { user: "hello", assistant: "hi" }
  );

  assert.equal(requests.length, 1);
  const summaryUpdates = updates.filter((update) => update.sql.includes("UPDATE chats SET summary"));
  assert.equal(summaryUpdates.length, 1);
  assert.equal(summaryUpdates[0].args[0], "Fallback group summary.");
});
