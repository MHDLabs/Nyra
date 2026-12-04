import { test } from "node:test";
import assert from "node:assert/strict";
import { getTriggerConfig } from "../src/db/settings.js";
import { NYRA_VARIANTS } from "../src/config.js";

function triggerEnv(rows, { fail = false } = {}) {
  let prepareCalls = 0;
  let lastSql = "";
  return {
    get prepareCalls() { return prepareCalls; },
    get lastSql() { return lastSql; },
    DB: {
      prepare(sql) {
        prepareCalls++;
        lastSql = sql;
        return {
          async all() {
            if (fail) throw new Error("db down");
            return { results: rows };
          }
        };
      }
    }
  };
}

test("getTriggerConfig reads all trigger settings in a single D1 query", async () => {
  const env = triggerEnv([
    { key: "trigger_enabled", value: "0" },
    { key: "trigger_reply", value: "1" },
    { key: "trigger_mention", value: "0" },
    { key: "trigger_words", value: "alpha,beta" },
    { key: "guest_mode", value: "true" },
    { key: "unrelated", value: "ignored" }
  ]);
  const cfg = await getTriggerConfig(env);
  assert.equal(env.prepareCalls, 1);
  for (const key of ["trigger_enabled", "trigger_reply", "trigger_mention", "trigger_words", "guest_mode"]) {
    assert.ok(env.lastSql.includes(key), key);
  }
  assert.equal(cfg.enabled, false);
  assert.equal(cfg.reply, true);
  assert.equal(cfg.mention, false);
  assert.deepEqual(cfg.words, ["alpha", "beta"]);
  assert.equal(cfg.guestMode, true);
});

test("getTriggerConfig applies defaults for missing settings", async () => {
  const cfg = await getTriggerConfig(triggerEnv([]));
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.reply, true);
  assert.equal(cfg.mention, true);
  assert.deepEqual(cfg.words, NYRA_VARIANTS);
  assert.equal(cfg.guestMode, false);
});

test("getTriggerConfig treats invalid and empty setting values like the old per-key reads", async () => {
  const cfg = await getTriggerConfig(triggerEnv([
    { key: "trigger_enabled", value: "yes" },
    { key: "trigger_words", value: "  , , " },
    { key: "guest_mode", value: "yes" }
  ]));
  assert.equal(cfg.enabled, true);
  assert.deepEqual(cfg.words, NYRA_VARIANTS);
  assert.equal(cfg.guestMode, false);

  const off = await getTriggerConfig(triggerEnv([
    { key: "trigger_enabled", value: "0" },
    { key: "guest_mode", value: "1" }
  ]));
  assert.equal(off.enabled, false);
  assert.equal(off.guestMode, true);
});

test("getTriggerConfig falls back to defaults when D1 fails", async () => {
  const cfg = await getTriggerConfig(triggerEnv([], { fail: true }));
  assert.equal(cfg.enabled, true);
  assert.deepEqual(cfg.words, NYRA_VARIANTS);
  assert.equal(cfg.guestMode, false);
});
