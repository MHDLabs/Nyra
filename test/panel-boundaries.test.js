import { test } from "node:test";
import assert from "node:assert/strict";
import { routeAdminPanel } from "../src/admin-panel/router.js";
import { createSession } from "../src/admin-panel/auth.js";

function panelEnv() {
  const store = new Map();
  return {
    ADMIN_PANEL_PASSWORD: "panel-password-for-tests",
    ADMIN_IDS: "123456",
    TELEGRAM_BOT_TOKEN: "fake-token-for-tests",
    KV: {
      async get(key) { return store.has(key) ? store.get(key) : null; },
      async put(key, value) { store.set(key, value); },
      async delete(key) { store.delete(key); },
    },
    DB: {
      prepare() {
        throw new Error("panel boundary tests must not touch D1");
      },
    },
  };
}

async function authedRequest(env, path, method = "GET", body = null) {
  const token = await createSession(env);
  return new Request("https://panel.local" + path, {
    method,
    headers: {
      cookie: "nyra_admin_session=" + token,
      "content-type": "application/json",
    },
    ...(body && method !== "GET" && method !== "HEAD" ? { body: JSON.stringify(body) } : {}),
  });
}

test("panel denies model/provider/key management server-side", async () => {
  const env = panelEnv();
  for (const [path, method] of [
    ["/admin-api/models", "GET"],
    ["/admin-api/models", "POST"],
    ["/admin-api/models/abc", "PATCH"],
    ["/admin-api/models/abc", "DELETE"],
  ]) {
    const res = await routeAdminPanel(env, {}, await authedRequest(env, path, method, {}), path);
    assert.equal(res.status, 403, path + " " + method);
    assert.match(await res.text(), /forbidden_scope/);
  }
});

test("panel denies maintenance, user profiles, group settings and failed-update replay", async () => {
  const env = panelEnv();
  for (const [path, method] of [
    ["/admin-api/maintenance", "GET"],
    ["/admin-api/maintenance", "PATCH"],
    ["/admin-api/users", "GET"],
    ["/admin-api/users/42", "GET"],
    ["/admin-api/users/42", "PATCH"],
    ["/admin-api/users/42/avatar", "GET"],
    ["/admin-api/groups/42", "PATCH"],
    ["/admin-api/failed-updates", "GET"],
    ["/admin-api/failed-updates/1/replay", "POST"],
  ]) {
    const res = await routeAdminPanel(env, {}, await authedRequest(env, path, method, {}), path);
    assert.equal(res.status, 403, path + " " + method);
    assert.match(await res.text(), /forbidden_scope/);
  }
});

test("panel still serves its allowed identity endpoint to an authenticated session", async () => {
  const env = panelEnv();
  const res = await routeAdminPanel(env, {}, await authedRequest(env, "/admin-api/me"), "/admin-api/me");
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, role: "admin" });
});

test("panel rejects unauthenticated access to protected routes", async () => {
  const env = panelEnv();
  const res = await routeAdminPanel(
    env, {},
    new Request("https://panel.local/admin-api/me", { method: "GET" }),
    "/admin-api/me"
  );
  assert.equal(res.status, 401);
});
