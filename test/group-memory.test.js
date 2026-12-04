import { test } from "node:test";
import assert from "node:assert/strict";
import { listGroupMemory, addGroupMemory, editGroupMemory, deleteGroupMemoryEntry, clearGroupMemory, getMemoryGeneration } from "../src/memory/group-memory.ts";

function fakeD1() {
  const entries = new Map();
  const audits = [];
  const chats = new Map([[10, { chat_id: 10, summary: "old summary", memory_generation: 2 }]]);
  return {
    entries, audits, chats,
    prepare(sql) {
      return {
        bind: (...args) => ({
          run: async () => {
            if (sql.startsWith("INSERT INTO group_memories")) {
              entries.set(args[0], { entry_id: args[0], chat_id: args[1], content: args[2], author_id: args[3], created_at: args[4], updated_at: args[5] });
              return { meta: { changes: 1 } };
            }
            if (sql.startsWith("UPDATE group_memories")) {
              const e = entries.get(args[2]);
              if (e && e.chat_id === args[3]) { e.content = args[0]; e.updated_at = args[1]; return { meta: { changes: 1 } }; }
              return { meta: { changes: 0 } };
            }
            if (sql.startsWith("DELETE FROM group_memories")) {
              let n = 0;
              for (const [k, v] of [...entries]) {
                if (args.length === 1 ? v.chat_id === args[0] : (k === args[0] && v.chat_id === args[1])) { entries.delete(k); n++; }
              }
              return { meta: { changes: n } };
            }
            if (sql.startsWith("UPDATE chats SET summary")) {
              const c = chats.get(args[1]);
              if (c) { c.summary = ""; c.memory_generation = (c.memory_generation || 0) + 1; }
              return { meta: { changes: 1 } };
            }
            if (sql.startsWith("INSERT INTO group_memory_audit")) audits.push({ chat_id: args[0], actor_id: args[1], action: args[2] });
            return { meta: { changes: 1 } };
          },
          first: async () => chats.get(args[0]) ?? null,
          all: async () => ({ results: [...entries.values()].filter((e) => e.chat_id === args[0]) }),
        }),
      };
    },
  };
}

const adminOf10 = async (chatId, userId) => chatId === 10 && userId === 1;
const neverAdmin = async () => false;
const flakyAdmin = async () => { throw new Error("bot not admin"); };

test("group memory: admin CRUD, cross-group isolation, stale/unverified admin denied", async () => {
  const db = fakeD1();
  const entry = await addGroupMemory(db, adminOf10, 10, 1, "Team standup is Monday");
  assert.equal(entry.chat_id, 10);
  assert.equal((await listGroupMemory(db, adminOf10, 10, 1)).length, 1);
  await assert.rejects(() => listGroupMemory(db, adminOf10, 11, 1), /administrator/);
  await assert.rejects(() => listGroupMemory(db, neverAdmin, 10, 2), /administrator/);
  await assert.rejects(() => listGroupMemory(db, flakyAdmin, 10, 1), /administrator/);
  assert.equal(await editGroupMemory(db, adminOf10, 10, 1, entry.entry_id, "Standup is Tuesday"), true);
  assert.equal(await editGroupMemory(db, adminOf10, 10, 1, "missing", "x"), false);
  assert.equal(await deleteGroupMemoryEntry(db, adminOf10, 10, 1, entry.entry_id), true);
  assert.equal((await listGroupMemory(db, adminOf10, 10, 1)).length, 0);
  assert.ok(db.audits.every((a) => !JSON.stringify(a).includes("Standup")));
});

test("group memory: clear-all invalidates summary and bumps generation, audits without content", async () => {
  const db = fakeD1();
  await addGroupMemory(db, adminOf10, 10, 1, "secret group fact");
  await clearGroupMemory(db, adminOf10, 10, 1);
  assert.equal((await listGroupMemory(db, adminOf10, 10, 1)).length, 0);
  assert.equal(db.chats.get(10).summary, "");
  assert.equal(await getMemoryGeneration(db, 10), 3);
  const clearAudit = db.audits.find((a) => a.action === "clear_all");
  assert.ok(clearAudit);
  assert.ok(!JSON.stringify(db.audits).includes("secret group fact"));
});
