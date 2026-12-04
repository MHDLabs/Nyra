import { test } from "node:test";
import assert from "node:assert/strict";
import { showGroupMemoryMenu, handleGroupMemoryCallback } from "../src/handlers/group-memory-flow.js";

function telegramFetch(memberStatus) {
  const sent = [];
  const impl = async (url, options) => {
    const body = options ? JSON.parse(options.body) : {};
    if (String(url).includes("getChatMember")) {
      return new Response(JSON.stringify({ ok: true, result: { status: memberStatus, user: { id: body.user_id } } }), {
        headers: { "content-type": "application/json" },
      });
    }
    sent.push({ url: String(url), body });
    return new Response(JSON.stringify({ ok: true, result: { message_id: sent.length } }), {
      headers: { "content-type": "application/json" },
    });
  };
  return { impl, sent };
}

function flowEnv() {
  return {
    TELEGRAM_BOT_TOKEN: "fake-token-for-tests",
    DB: {
      prepare(sql) {
        return {
          bind() { return this; },
          async all() {
            if (String(sql).includes("FROM chats")) {
              return { results: [{ chat_id: -1001, title: "Test Group" }] };
            }
            return { results: [] };
          },
          async first() { return null; },
          async run() { return { meta: { changes: 1 } }; },
        };
      },
    },
    KV: { async get() { return null; }, async put() {}, async delete() {} },
  };
}

test("non-admin users see no eligible groups and learn nothing about group memory", async (t) => {
  const { impl, sent } = telegramFetch("member");
  const original = globalThis.fetch;
  globalThis.fetch = impl;
  t.after(() => { globalThis.fetch = original; });
  await showGroupMemoryMenu(flowEnv(), 100, 42);
  assert.equal(sent.length, 1);
  assert.match(sent[0].body.text, /No groups found/);
  assert.doesNotMatch(sent[0].body.text, /Test Group/);
});

test("verified administrators are offered their groups", async (t) => {
  const { impl, sent } = telegramFetch("administrator");
  const original = globalThis.fetch;
  globalThis.fetch = impl;
  t.after(() => { globalThis.fetch = original; });
  await showGroupMemoryMenu(flowEnv(), 100, 42);
  assert.equal(sent.length, 1);
  assert.match(sent[0].body.text, /Group memory/);
  const keyboard = JSON.parse(JSON.stringify(sent[0].body.reply_markup));
  assert.ok(JSON.stringify(keyboard).includes("gmem:pick:-1001"));
});

test("a stale-admin callback is denied without revealing entries", async (t) => {
  const { impl, sent } = telegramFetch("member");
  const original = globalThis.fetch;
  globalThis.fetch = impl;
  t.after(() => { globalThis.fetch = original; });
  const env = flowEnv();
  await handleGroupMemoryCallback(env, {}, {
    id: "q1",
    from: { id: 42 },
    message: { chat: { id: 100 }, message_id: 5 },
    data: "gmem:pick:-1001",
  });
  assert.ok(sent.length >= 1);
  const texts = sent.map((s) => s.body.text || "").join("\n");
  assert.match(texts, /Could not verify/);
});
