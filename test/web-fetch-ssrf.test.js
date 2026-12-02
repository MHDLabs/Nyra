import { test } from "node:test";
import assert from "node:assert/strict";
import { executeAgentTool } from "../src/tools.js";

// web_fetch DNS checks: answers embedding private IPv4 via translation
// prefixes, and redirects whose target resolves privately, must be rejected
// before any page request reaches the private destination.

test("web fetch rejects 6to4, Teredo and NAT64 DNS answers embedding private IPv4", async () => {
  const originalFetch = globalThis.fetch;
  try {
    for (const [label, aaaa] of [
      ["6to4", "2002:7f00:1::"],
      ["Teredo", "2001::7f00:1"],
      ["NAT64", "64:ff9b::7f00:1"],
      ["link-local", "fe81::1"]
    ]) {
      globalThis.fetch = async (url) => {
        const parsed = new URL(url);
        const type = parsed.searchParams.get("type");
        const data = type === "A" ? "93.184.216.34" : aaaa;
        return new Response(JSON.stringify({
          Answer: [{ name: "example.com", type: type === "A" ? 1 : 28, data }]
        }), { headers: { "content-type": "application/dns-json" } });
      };
      await assert.rejects(
        executeAgentTool({}, 1, "web_fetch", { url: "https://example.com" }),
        /non-public address/,
        label
      );
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("web fetch re-validates redirect targets and rejects private DNS answers", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.hostname === "cloudflare-dns.com") {
      const name = parsed.searchParams.get("name");
      const type = parsed.searchParams.get("type");
      const data = name === "example.com"
        ? (type === "A" ? "93.184.216.34" : null)
        : (type === "A" ? "10.0.0.5" : null);
      const answer = data ? [{ name, type: 1, data }] : [];
      return new Response(JSON.stringify({ Answer: answer }), {
        headers: { "content-type": "application/dns-json" }
      });
    }
    if (url === "https://example.com/") {
      return new Response("", { status: 302, headers: { location: "https://evil.example/" } });
    }
    throw new Error("page fetch must not reach a private redirect target: " + url);
  };
  await assert.rejects(
    executeAgentTool({}, 1, "web_fetch", { url: "https://example.com" }),
    /non-public address/
  );
});
