// GET /status — plain-text status and bootstrap endpoint for the Worker and Telegram webhook.
import type { NyraEnv } from "../../types/env.js";
import type { AdminIdResult } from "../utils/admin.js";
import { parseGroqApiKeys } from "../groq/config.js";
import { checkMemoryRate } from "../utils.js";
import { ensureWebhook, restoreDefaultMenuButton, tg } from "../telegram.js";
import { ensureSchema } from "../db.js";
import { getBuildInfo, checkUpstreamUpdate, UPSTREAM_REPO, UPSTREAM_BRANCH } from "../version.js";
import { getWebhookSecret } from "../crypto.js";

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message || String(err);
  return String(err);
}

export async function handleStatus(
  request: Request,
  env: NyraEnv,
  adminIds: AdminIdResult
): Promise<Response> {
  const clientIp = request.headers.get("CF-Connecting-IP") || "unknown";
  if (!checkMemoryRate("status:" + clientIp, 30, 60000)) {
    return new Response("Too Many Requests", { status: 429 });
  }
  try { await ensureSchema(env); }
  catch (error) {
    console.error("Status schema bootstrap failed:", error instanceof Error ? error.message : String(error));
    return new Response("Schema Unavailable", { status: 503 });
  }
  const origin = new URL(request.url).origin;
  const hook = await ensureWebhook(env, origin);
  await restoreDefaultMenuButton(env);
  const hookLine = hook.ok
    ? hook.status + " → " + hook.url
    : "problem: " + hook.status + (hook.detail ? " — " + hook.detail : "");
  const adminLine = adminIds.configured
    ? adminIds.valid.length +
      " configured" +
      (adminIds.invalid.length
        ? "; " +
          adminIds.invalid.length +
          " non-numeric entr" +
          (adminIds.invalid.length === 1 ? "y" : "ies") +
          " ignored"
        : "")
    : "NOT CONFIGURED — set ADMIN_IDS to your numeric Telegram user ID(s) in wrangler.toml [vars] and redeploy";

  const build = getBuildInfo(env);
  const buildLine = build.shortSha
    ? build.shortSha +
      (build.ref ? " (" + build.ref + ")" : "") +
      (build.builtAt ? " @ " + build.builtAt : "") +
      " [" +
      build.source +
      "]"
    : "unknown (deploy without CI build metadata)";

  let updateLine = "not checked";
  try {
    const upd = await checkUpstreamUpdate(env);
    if (!upd.ok) {
      updateLine = "check failed (" + (upd.error || "error") + ")";
    } else if (upd.updateAvailable === true) {
      updateLine =
        "UPDATE AVAILABLE — upstream " +
        UPSTREAM_REPO +
        "@" +
        UPSTREAM_BRANCH +
        " is " +
        (upd.upstream && upd.upstream.shortSha ? upd.upstream.shortSha : "?");
    } else if (upd.updateAvailable === false) {
      updateLine = "up to date with " + UPSTREAM_REPO + "@" + UPSTREAM_BRANCH;
    } else {
      updateLine =
        "upstream " +
        (upd.upstream && upd.upstream.shortSha ? upd.upstream.shortSha : "?") +
        " (local SHA unknown)";
    }
  } catch {
    updateLine = "check error";
  }

  // Live Telegram diagnostics (no secrets printed).
  let botLine = "unknown";
  let tgHookLine = "unknown";
  try {
    const me = await tg(env, "getMe", {});
    if (me && me.ok && me.result) {
      const result = me.result as { username?: string; id?: number | string; can_join_groups?: boolean };
      botLine =
        "@" +
        (result.username || "?") +
        " id=" +
        result.id +
        " can_join=" +
        !!result.can_join_groups;
    } else {
      botLine = "getMe failed: " + ((me && me.description) || "error");
    }
  } catch (err) {
    botLine = "getMe error: " + errorMessage(err);
  }
  try {
    const info = await tg(env, "getWebhookInfo", {});
    if (info && info.ok && info.result) {
      const r = info.result as {
        url?: string;
        pending_update_count?: number;
        last_error_message?: string;
        last_error_date?: number;
      };
      tgHookLine =
        (r.url || "(none)") +
        " pending=" +
        (r.pending_update_count ?? "?") +
        (r.last_error_message ? " last_error=" + r.last_error_message : " last_error=none") +
        (r.last_error_date ? " last_error_at=" + r.last_error_date : "");
    } else {
      tgHookLine = "getWebhookInfo failed: " + ((info && info.description) || "error");
    }
  } catch {
    tgHookLine = "getWebhookInfo error";
  }

  let secretsLine = "ok";
  const missing: string[] = [];
  if (!env.TELEGRAM_BOT_TOKEN) missing.push("TELEGRAM_BOT_TOKEN");
  if (!(await getWebhookSecret(env))) missing.push("TELEGRAM_SECRET");
  if (missing.length) secretsLine = "MISSING/INVALID: " + missing.join(", ");

  // Fixed architecture: one provider (Groq), one fixed model. The
  // retired D1 model catalog is never consulted here.
  const groqConfigured = (() => {
    try { return parseGroqApiKeys(env.GROQ_API_KEYS).length > 0; } catch { return false; }
  })();
  const centralAILine = "Groq Qwen3.8 27B (fixed)";
  const modelsLine = groqConfigured ? "GROQ_API_KEYS configured" : "GROQ_API_KEYS NOT CONFIGURED";
  const modelEncryptionLine = groqConfigured ? "configured" : "NOT CONFIGURED";

  const body = [
    "Nyra is running.",
    "",
    "Secrets:     " + secretsLine,
    "Model keys:  " + modelEncryptionLine,
    "Central AI:  " + centralAILine,
    "Models:      " + modelsLine,
    "Webhook:     " + hookLine,
    "TG webhook:  " + tgHookLine,
    "Bot:         " + botLine,
    "Admin IDs:   " + adminLine,
    "Queue:       " + (env.NYRA_QUEUE ? "bound (NYRA_QUEUE)" : "MISSING — check the queues config in wrangler.toml"),
    "Build:       " + buildLine,
    "Updates:     " + updateLine,
    "",
    adminIds.configured
      ? "Send /start to the bot in Telegram."
      : "Admin commands are disabled until ADMIN_IDS is set."
  ].join("\n");
  return new Response(body, { status: 200, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store, no-cache, must-revalidate" } });
}
