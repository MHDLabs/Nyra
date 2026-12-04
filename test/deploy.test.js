import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("wrangler.toml declares Durable Objects with new_sqlite_classes only", () => {
  // Free-plan deploys reject KV-backed new_classes (Cloudflare API 10097);
  // the v1 migration must use SQLite-backed classes. See run #465.
  const toml = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
  assert.match(toml, /new_sqlite_classes\s*=\s*\[\s*"GroqKeyManagerDO"\s*,\s*"ConversationDO"\s*\]/);
  assert.ok(!/^new_classes\s*=/m.test(toml));
});

function exactUrlInList(urls, expected) {
  return urls.some(function (u) { return u === expected; });
}
function hostnameIs(url, host) {
  try { return new URL(url).hostname === host; } catch (e) { return false; }
}

import { extractWorkerUrls } from "../scripts/postdeploy.mjs";
import { parseAdminIds } from "../src/utils.js";

test("extractWorkerUrls finds the workers.dev URL and prefers it first", () => {
  const output = [
    "wrangler deploy",
    "Uploaded nyra (1.23 sec)",
    "Deployed nyra triggers (2026-01-01)",
    "  https://chat.example.com/hook",
    "  https://nyra.abc123.workers.dev",
    "Current Version ID: 1234-5678",
    "Docs: https://developers.cloudflare.com/workers/"
  ].join("\n");
  const urls = extractWorkerUrls(output);
  assert.ok(exactUrlInList(urls, "https://nyra.abc123.workers.dev"));
  assert.ok(urls.some(function (u) { return hostnameIs(u, "nyra.abc123.workers.dev"); }));
  assert.ok(exactUrlInList(urls, "https://chat.example.com/hook"));
  assert.equal(urls[0], "https://nyra.abc123.workers.dev");
  assert.ok(!exactUrlInList(urls, "https://developers.cloudflare.com/workers/"));
  assert.ok(!urls.some(function (u) { return hostnameIs(u, "developers.cloudflare.com"); }));
});

test("extractWorkerUrls strips trailing punctuation and dedupes", () => {
  const urls = extractWorkerUrls("see https://nyra.x.workers.dev. then https://nyra.x.workers.dev, again");
  assert.deepEqual(urls, ["https://nyra.x.workers.dev"]);
});

test("extractWorkerUrls filters known non-Worker hosts", () => {
  const output = [
    "https://api.telegram.org/bot123/getWebhookInfo",
    "https://dash.cloudflare.com/abc/workers",
    "https://nyra.zzz.workers.dev"
  ].join(" ");
  assert.deepEqual(extractWorkerUrls(output), ["https://nyra.zzz.workers.dev"]);
});

test("parseAdminIds accepts only numeric entries", () => {
  const r = parseAdminIds("123, 456 ,abc,");
  assert.deepEqual(r.valid, ["123", "456"]);
  assert.deepEqual(r.invalid, ["abc"]);
  assert.equal(r.configured, true);
});

test("parseAdminIds reports unconfigured and invalid-only input", () => {
  assert.equal(parseAdminIds("").configured, false);
  assert.equal(parseAdminIds(undefined).configured, false);
  const r = parseAdminIds("@user, 12.5");
  assert.equal(r.configured, false);
  assert.equal(r.valid.length, 0);
  assert.equal(r.invalid.length, 2);
});
