// Stable application entry point for Nyra's single fixed Groq runtime.
// All AI operations use the fixed Groq adapter (qwen/qwen3.8-27b) via
// runGroqTurn; there is no model catalog, provider registry, or fallback.
export { normalizeError, humanizeError, shouldNotifyAdmin } from "./providers/errors.js";
export { GROQ_MODEL_ID, GROQ_BASE_URL, parseGroqApiKeys, redactGroqKeys } from "./groq/config.js";
export { groqChatCompletion, GroqError, GroqTemporarilyUnavailable } from "./groq/adapter.js";
export { runGroqTurn } from "./groq/runner.js";
export { createGroqDeps, tryCreateGroqDeps } from "./groq/deps.js";
export type { ChatMessage, GroqCompletion } from "./groq/adapter.js";

import type { NyraEnv } from "../types/env.js";
import { ADMIN_NOTIFY_THROTTLE_TTL } from "./config.js";
import { truncate, escapeHtml, getAdminIds } from "./utils.js";
import { sendMessage } from "./telegram.js";
import { humanizeError } from "./providers/errors.js";
import { redactGroqKeys, tryParseGroqApiKeys } from "./groq/config.js";

function redactForAdmin(env: NyraEnv, value: unknown): string {
  const keys = tryParseGroqApiKeys(env.GROQ_API_KEYS) ?? [];
  return redactGroqKeys(String(value || ""), keys)
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, "[REDACTED]");
}

export async function notifyAdminOnError(env: NyraEnv, opts: Record<string, unknown>): Promise<void> {
  try {
    const admins = getAdminIds(env);
    if (admins.length === 0) return;
    const category = String(opts.category || "unknown");
    const throttleKey = "anotify:" + category + ":groq";
    try {
      if (await env.KV.get(throttleKey) === "1") return;
      await env.KV.put(throttleKey, "1", { expirationTtl: ADMIN_NOTIFY_THROTTLE_TTL });
    } catch { /* throttling is best-effort */ }
    const lines = [
      "🚨 <b>Nyra Error Alert</b>",
      "",
      "<b>Model:</b> <code>qwen/qwen3.8-27b (Groq)</code>",
      "<b>Category:</b> <code>" + escapeHtml(category) + "</code>",
      "<b>Message:</b> " + escapeHtml(humanizeError(category)),
      "<b>Attempts:</b> " + (opts.attempts || 1),
    ];
    if (opts.raw_error) {
      lines.push("<b>Last error:</b> <code>" + escapeHtml(truncate(redactForAdmin(env, opts.raw_error), 300)) + "</code>");
    }
    if (opts.user_id) lines.push("<b>User:</b> <code>" + opts.user_id + "</code>");
    if (opts.chat_id) lines.push("<b>Chat:</b> <code>" + opts.chat_id + "</code>");
    lines.push("<b>Time:</b> " + new Date().toISOString());
    const message = lines.join("\n");
    for (const adminId of admins) {
      await sendMessage(env, adminId, message, { parse_mode: "HTML" });
    }
  } catch (error) {
    console.error("notifyAdminOnError failed:", redactForAdmin(env, error instanceof Error ? error.message : error));
  }
}
