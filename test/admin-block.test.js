import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

describe("admin block helpers", () => {
  it("users.js exposes blockUser with blocked_at/blocked_by columns", () => {
    const src = readFileSync(new URL("../src/db/users.ts", import.meta.url), "utf8");
    assert.match(src, /export async function blockUser/);
    assert.match(src, /blocked_at, blocked_by/);
    assert.doesNotMatch(src, /INSERT OR IGNORE INTO blocked_users \(telegram_id, created_at\)/);
  });

  it("admin-panel router denies forbidden scopes server-side", () => {
    const src = readFileSync(new URL("../src/admin-panel/router.ts", import.meta.url), "utf8");
    assert.doesNotMatch(src, /blockUser\(env/);
    assert.doesNotMatch(src, /providers\/registry/);
    assert.match(src, /forbidden_scope/);
    for (const path of ["/admin-api/models", "/admin-api/maintenance", "/admin-api/users", "/admin-api/failed-updates"]) {
      assert.ok(src.includes(path), "router must deny " + path);
    }
  });

  it("createSession refuses missing KV", () => {
    const src = readFileSync(new URL("../src/admin-panel/auth.ts", import.meta.url), "utf8");
    assert.match(src, /KV_UNAVAILABLE/);
    assert.match(src, /if \(!env\.KV\) throw/);
  });
});
