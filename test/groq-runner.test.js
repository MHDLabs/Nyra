import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runGroqTurn } from "../src/groq/runner.js";
import { createGroqDeps } from "../src/groq/deps.js";
import { GROQ_CHAT_COMPLETIONS_URL, GROQ_MODEL_ID } from "../src/groq/config.js";
import { sanitizeChatMessages } from "../src/groq/adapter.js";

const KEY_A = "gsk_test_key_aaaaaaaaaaaaaaaaaaaa";
const KEY_B = "gsk_test_key_bbbbbbbbbbbbbbbbbbbb";

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function groqAnswer(content) {
  return jsonResponse({ choices: [{ message: { content, tool_calls: [] } }], usage: { prompt_tokens: 10, completion_tokens: 5 } });
}

function groqToolCall(id, name, args) {
  return jsonResponse({
    choices: [{
      message: {
        content: null,
        tool_calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }],
      },
    }],
    usage: { prompt_tokens: 10, completion_tokens: 5 },
  });
}

function memoryEnv() {
  let current = "{}";
  return {
    DB: {
      prepare() {
        return {
          args: [],
          bind(...args) { this.args = args; return this; },
          async first() { return { memory_data: current, memory_mode: "normal" }; },
          async run() {
            if (this.args[3] === current || this.args[2] !== undefined) current = this.args[0];
            return { meta: { changes: 1 } };
          },
        };
      },
    },
  };
}

test("unified Groq turn executes a tool call and returns the follow-up answer", async () => {
  const requests = [];
  const envObj = { GROQ_API_KEYS: KEY_A };
  const deps = createGroqDeps(envObj);
  deps.fetchImpl = async (url, options) => {
    const body = JSON.parse(options.body);
    requests.push({ url: String(url), headers: options.headers, body });
    if (requests.length === 1) return groqToolCall("c1", "remember_fact", { fact: "Prefers brief replies" });
    return groqAnswer("Saved: Prefers brief replies");
  };
  const env = memoryEnv();
  const result = await runGroqTurn(deps, env, [{ role: "user", content: "remember that I prefer brief replies" }], { maxTokens: 200 });
  assert.equal(result.kind, "answer");
  assert.equal(result.text, "Saved: Prefers brief replies");
  assert.equal(result.toolCallsExecuted, 1);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].url, GROQ_CHAT_COMPLETIONS_URL);
  assert.equal(requests[0].body.model, GROQ_MODEL_ID);
  assert.equal(requests[0].headers.Authorization, "Bearer " + KEY_A);
  assert.equal(requests[1].body.messages.at(-1).role, "tool");
  assert.equal(requests[1].body.messages.at(-1).tool_call_id, "c1");
});

test("defer mode returns tool calls without executing them (fast path)", async () => {
  const deps = createGroqDeps({ GROQ_API_KEYS: KEY_A });
  deps.fetchImpl = async () => groqToolCall("c9", "web_search", { query: "news" });
  const result = await runGroqTurn(deps, {}, [{ role: "user", content: "search the news" }], { toolMode: "defer" });
  assert.equal(result.kind, "needs_continuation");
  assert.equal(result.toolCalls.length, 1);
  assert.equal(result.toolCalls[0].name, "web_search");
});

test("a 429 rotates to the next key within one logical attempt", async () => {
  const auths = [];
  const deps = createGroqDeps({ GROQ_API_KEYS: KEY_A + "," + KEY_B });
  deps.fetchImpl = async (url, options) => {
    auths.push(options.headers.Authorization);
    if (auths.length === 1) return jsonResponse({ error: { message: "rate limited" } }, 429, { "retry-after": "0" });
    return groqAnswer("ok after rotation");
  };
  const result = await runGroqTurn(deps, {}, [{ role: "user", content: "hi" }], {});
  assert.equal(result.text, "ok after rotation");
  assert.deepEqual(auths, ["Bearer " + KEY_A, "Bearer " + KEY_B]);
});

test("a 401 quarantines the key and the next key serves the turn", async () => {
  const auths = [];
  const deps = createGroqDeps({ GROQ_API_KEYS: KEY_A + "," + KEY_B });
  deps.fetchImpl = async (url, options) => {
    auths.push(options.headers.Authorization);
    if (auths.length === 1) return jsonResponse({ error: { message: "invalid key" } }, 401);
    return groqAnswer("ok");
  };
  const result = await runGroqTurn(deps, {}, [{ role: "user", content: "hi" }], {});
  assert.equal(result.text, "ok");
  assert.equal(auths[0], "Bearer " + KEY_A);
  assert.equal(auths[1], "Bearer " + KEY_B);
});

test("all keys cooling down yields a controlled temporary-unavailable error", async () => {
  const deps = createGroqDeps({ GROQ_API_KEYS: KEY_A + "," + KEY_B });
  deps.fetchImpl = async () => jsonResponse({ error: { message: "rate limited" } }, 429, { "retry-after": "60" });
  await assert.rejects(
    () => runGroqTurn(deps, {}, [{ role: "user", content: "hi" }], {}),
    (err) => err.name === "GroqTemporarilyUnavailable"
  );
});

test("image inputs are capped at 3, the rest are dropped, text is kept", () => {
  const content = [{ type: "text", text: "describe" }];
  for (let i = 0; i < 5; i++) content.push({ type: "image_url", image_url: { url: "data:image/png;base64,x" + i } });
  const [sanitized] = sanitizeChatMessages([{ role: "user", content }]);
  const images = sanitized.content.filter((p) => p.type === "image_url");
  assert.equal(images.length, 3);
  assert.ok(sanitized.content.some((p) => p.type === "text"));
});

test("the handler no longer streams and uses the buffered unified Groq turn", () => {
  const src = readFileSync(new URL("../src/handlers/ai-message.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src, /streamCentralAI/);
  assert.doesNotMatch(src, /retryWithCloudflare/);
  assert.match(src, /runGroqTurn/);
  assert.match(src, /needs_continuation/);
  assert.match(src, /Messenger/);
});

test("no provider registry, Workers AI, or cross-provider fallback remains in src", async () => {
  const { readdirSync, readFileSync: readSync, statSync } = await import("node:fs");
  const { join } = await import("node:path");
  const root = new URL("../src", import.meta.url).pathname;
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (full.endsWith(".ts")) files.push(full);
    }
  };
  walk(root);
  const banned = [/providers\/registry/, /streamCloudflareAI/, /getCentralAIConfig/, /AI_MODEL/, /AI_BASE_URL/, /AI_API_KEY/];
  for (const file of files) {
    const text = readSync(file, "utf8");
    for (const pattern of banned) {
      assert.doesNotMatch(text, pattern, file + " must not reference " + pattern);
    }
  }
  assert.ok(files.length > 20);
});
