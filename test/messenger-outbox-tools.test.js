import { test } from "node:test";
import assert from "node:assert/strict";
import { Messenger, splitTelegramText, classifyTelegramError } from "../src/telegram/messenger.ts";
import { createOutboxRecord, updateOutboxRecord, getOutboxRecord, listPendingOutbox } from "../src/telegram/outbox.ts";
import { validateToolArguments, getToolDefinition, executeAgentTool } from "../src/tools.ts";

function fakeFetch(responses) {
  let i = 0;
  return async (_url, init) => {
    const response = responses[Math.min(i++, responses.length - 1)];
    if (response instanceof Error) throw response;
    return new Response(JSON.stringify(response.body), { status: response.status, headers: { "Content-Type": "application/json" } });
  };
}

test("splitTelegramText never breaks surrogate pairs", () => {
  const text = "a".repeat(4090) + "😀😀😀😀😀😀😀😀";
  const parts = splitTelegramText(text);
  assert.ok(parts.every((p) => Array.from(p).length <= 4096));
  assert.equal(parts.join(""), text);
});

test("messenger: 429 honours retry_after, not-modified is a no-op success, parse fallback retries plain", async () => {
  const messenger = new Messenger({
    token: "synthetic-token",
    fetchImpl: fakeFetch([{ status: 429, body: { ok: false, description: "Too Many Requests", parameters: { retry_after: 1 } } }, { status: 200, body: { ok: true, result: { message_id: 5 } } }]),
    sleepImpl: async () => {},
  });
  const sent = await messenger.sendMessage(1, "hi");
  assert.equal(sent.ok, true);
  assert.equal(sent.result?.message_id, 5);

  const messenger2 = new Messenger({
    token: "synthetic-token",
    fetchImpl: fakeFetch([{ status: 400, body: { ok: false, description: "Bad Request: message is not modified" } }]),
  });
  const edited = await messenger2.editMessageText(1, 5, "same");
  assert.equal(edited.ok, true);
  assert.equal(edited.category, "not_modified");

  let bodies = [];
  const messenger3 = new Messenger({
    token: "synthetic-token",
    fetchImpl: async (_url, init) => {
      bodies.push(JSON.parse(init.body));
      if (bodies.length === 1) return new Response(JSON.stringify({ ok: false, description: "Bad Request: can't parse entities" }), { status: 400 });
      return new Response(JSON.stringify({ ok: true, result: { message_id: 6 } }), { status: 200 });
    },
  });
  const parsed = await messenger3.sendMessage(1, "x", { parse_mode: "HTML" });
  assert.equal(parsed.ok, true);
  assert.equal(bodies[1].parse_mode, undefined);
});

test("messenger: ambiguous timeout is recorded, never auto-resent; blocked is classified", async () => {
  const abort = new Error("aborted");
  abort.name = "AbortError";
  const messenger = new Messenger({ token: "synthetic-token", fetchImpl: async () => { throw abort; } });
  const result = await messenger.sendMessage(1, "hi");
  assert.equal(result.ok, false);
  assert.equal(result.ambiguous, true);
  assert.equal(result.category, "ambiguous");
  assert.equal(classifyTelegramError(403, "Forbidden: bot was blocked by the user"), "blocked");
});

function fakeD1() {
  const rows = new Map();
  return {
    rows,
    prepare(sql) {
      return {
        bind: (...args) => ({
          run: async () => {
            if (sql.startsWith("INSERT INTO telegram_outbox")) {
              rows.set(args[0], { outbox_id: args[0], conversation_key: args[1], turn_id: args[2], job_id: args[3], chat_id: args[4], message_id: args[5], method: args[6], status: args[7], attempts: 0, last_error_category: null, retry_at: null, created_at: args[8], updated_at: args[9] });
            }
            if (sql.startsWith("UPDATE telegram_outbox")) {
              const row = rows.get(args[args.length - 1]);
              if (row) { row.status = args[1]; row.attempts = args[2]; row.message_id = args[3]; row.updated_at = args[0]; }
            }
            return { meta: { changes: 1 } };
          },
          first: async () => rows.get(args[0]) ?? null,
          all: async () => ({ results: [...rows.values()].filter((r) => r.status === "pending" || r.status === "retry_scheduled") }),
        }),
      };
    },
  };
}

test("outbox: create, update, pending list", async () => {
  const db = fakeD1();
  await createOutboxRecord(db, { outbox_id: "o1", conversation_key: "c:1", turn_id: "t1", job_id: null, chat_id: 1, message_id: null, method: "sendMessage" });
  await updateOutboxRecord(db, "o1", { status: "sent", attempts: 1, message_id: 9 });
  const row = await getOutboxRecord(db, "o1");
  assert.equal(row.status, "sent");
  assert.equal(row.message_id, 9);
  assert.deepEqual(await listPendingOutbox(db), []);
});

test("tool registry: schema validation, unknown and web_fetch rejected, scope enforced", async () => {
  const def = getToolDefinition("remember_fact");
  assert.equal(def.mutating, true);
  assert.throws(() => validateToolArguments(def, JSON.stringify({ fact: 1 })), /Missing or invalid/);
  assert.throws(() => validateToolArguments(def, JSON.stringify({ fact: "x", extra: "y" })), /Unexpected/);
  await assert.rejects(() => executeAgentTool({}, { kind: "personal", userId: 1 }, "web_fetch", { url: "https://example.com" }), /not permitted/);
  await assert.rejects(() => executeAgentTool({}, { kind: "personal", userId: 1 }, "made_up_tool", {}), /not permitted/);
  await assert.rejects(() => executeAgentTool({}, { kind: "personal", userId: 1 }, "react_to_message", { emoji: "👍" }), /scope/);
  await assert.rejects(() => executeAgentTool({}, { kind: "group", userId: 1, chatId: 2, messageId: 3 }, "remember_fact", { fact: "x" }), /scope/);
});
