import { test } from "node:test";
import assert from "node:assert/strict";
import { isPublicIpAddress } from "../src/utils/provider-url.js";
import { validateModelBaseUrl } from "../src/providers/registry.js";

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

test("custom provider URLs reject mapped, link-local and trailing-dot local hosts", () => {
  for (const url of [
    "https://[::ffff:127.0.0.1]/v1",
    "https://[::ffff:7f00:1]/v1",
    "https://[fe81::1]/v1",
    "https://[febf::1]/v1",
    "https://[2002:7f00:1::]/v1",
    "https://[2001:db8::1]/v1",
    "https://[64:ff9b::10.0.0.1]/v1",
    "https://localhost./v1",
    "https://router.local./v1",
    "https://example.internal./v1"
  ]) {
    assert.throws(() => validateModelBaseUrl(url), /Private|reserved/, url);
  }
  assert.equal(validateModelBaseUrl("https://api.groq.com/openai/v1"), "https://api.groq.com/openai/v1");
  assert.equal(validateModelBaseUrl("https://[2606:4700:4700::1111]/v1"), "https://[2606:4700:4700::1111]/v1");
  assert.equal(validateModelBaseUrl("http://localhost:8787/v1"), "http://localhost:8787/v1");
  assert.equal(validateModelBaseUrl("http://[::1]:8787/v1"), "http://[::1]:8787/v1");
});
