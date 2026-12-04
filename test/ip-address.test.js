import { test } from "node:test";
import assert from "node:assert/strict";
import { isPublicIpAddress } from "../src/utils/provider-url.js";
import { GROQ_BASE_URL, GROQ_MODEL_ID } from "../src/groq/config.js";

test("public IP literals are accepted", () => {
  for (const ip of ["8.8.8.8", "1.1.1.1", "93.184.216.34", "2606:4700:4700::1111", "2001:4860:4860::8888"]) {
    assert.equal(isPublicIpAddress(ip), true, ip);
  }
});

test("private, loopback, link-local and reserved IPv4 literals are rejected", () => {
  for (const ip of [
    "0.0.0.0", "10.0.0.1", "127.0.0.1", "127.1.2.3", "169.254.169.254",
    "172.16.0.1", "172.31.255.255", "192.168.0.1", "192.0.2.1", "192.0.0.1",
    "100.64.0.1", "198.18.0.1", "198.51.100.1", "203.0.113.1", "224.0.0.1", "240.0.0.1"
  ]) {
    assert.equal(isPublicIpAddress(ip), false, ip);
  }
});

test("private IPv6 literals, including the full link-local range, are rejected", () => {
  for (const ip of [
    "::", "::1", "fc00::1", "fd12:3456::1", "fe80::1", "fe81::1", "fe90::1",
    "fea0::1", "febf::1", "2001:db8::1", "100::1"
  ]) {
    assert.equal(isPublicIpAddress(ip), false, ip);
  }
});

test("IPv4-mapped, 6to4, Teredo and NAT64 embeddings of private IPv4 are rejected", () => {
  for (const ip of [
    "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:10.0.0.1", "::ffff:a00:1",
    "2002:7f00:1::", "2002:a00:1::", "2001::7f00:1", "2001:0:4136:e378:8000:63bf:3fff:fdd2",
    "64:ff9b::7f00:1", "64:ff9b::a00:1", "64:ff9b:1::1", "::127.0.0.1"
  ]) {
    assert.equal(isPublicIpAddress(ip), false, ip);
  }
});

test("malformed literals and hostnames fail closed", () => {
  for (const ip of ["", "not-an-ip", "999.1.1.1", "1.2.3", "::ffff:9999::1", "example.com", null, 42]) {
    assert.equal(isPublicIpAddress(ip), false, String(ip));
  }
});

test("the fixed Groq endpoint is HTTPS and literal-IP hosts stay rejected by the IP parser", () => {
  assert.equal(GROQ_BASE_URL, "https://api.groq.com/openai/v1");
  assert.equal(GROQ_MODEL_ID, "qwen/qwen3.8-27b");
  assert.equal(new URL(GROQ_BASE_URL).protocol, "https:");
  // The literal-IP parser is the shared check for any literal host that
  // ever appears in URL handling; mapped/private literals fail closed.
  for (const ip of ["::ffff:127.0.0.1", "fe81::1", "2002:7f00:1::", "2001:db8::1", "64:ff9b::10.0.0.1"]) {
    assert.equal(isPublicIpAddress(ip), false, ip);
  }
  assert.equal(isPublicIpAddress("93.184.216.34"), true);
});
