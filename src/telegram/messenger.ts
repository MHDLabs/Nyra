// Central Telegram Messenger + persistent Outbox. All Telegram
// delivery goes through here; scattered direct send/edit calls are
// migrated to this module. Telegram provides no general idempotency
// key for sendMessage: a timeout after acceptance leaves delivery
// ambiguous, so ambiguous sends are recorded as ambiguous and are
// NEVER blindly resent.
import { TELEGRAM_API, TELEGRAM_TIMEOUT_MS } from "../config.js";

export const TELEGRAM_MAX_TEXT = 4096;
export const TELEGRAM_MAX_CAPTION = 1024;

export type TelegramErrorCategory =
  | "rate_limited"
  | "blocked"
  | "not_found"
  | "invalid_entities"
  | "not_modified"
  | "transient"
  | "permanent"
  | "ambiguous"
  | "unknown";

export type TelegramResult = {
  ok: boolean;
  result?: { message_id: number; [key: string]: unknown };
  description?: string;
  error_code?: number;
  parameters?: { retry_after?: number };
  category?: TelegramErrorCategory;
  ambiguous?: boolean;
};

export function classifyTelegramError(
  errorCode: number | undefined,
  description: string,
  ambiguous = false
): TelegramErrorCategory {
  const desc = description.toLowerCase();
  if (ambiguous) return "ambiguous";
  if (errorCode === 429) return "rate_limited";
  if (desc.includes("message is not modified")) return "not_modified";
  if (desc.includes("bot was blocked") || desc.includes("user is deactivated") || desc.includes("forbidden")) return "blocked";
  if (desc.includes("chat not found") || desc.includes("message to delete not found") || desc.includes("message_id_invalid")) return "not_found";
  if (desc.includes("can't parse entities") || desc.includes("entity") && desc.includes("invalid")) return "invalid_entities";
  if (errorCode && errorCode >= 500) return "transient";
  if (errorCode && errorCode >= 400) return "permanent";
  return "unknown";
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Split text at Telegram limits without breaking Unicode code points.
 * Splits prefer paragraph/line boundaries, then spaces, then hard cuts
 * on code-point boundaries (never inside a surrogate pair).
 */
export function splitTelegramText(text: string, maxLength = TELEGRAM_MAX_TEXT): string[] {
  const points = Array.from(String(text || ""));
  if (points.length <= maxLength) return [String(text || "")];
  const chunks: string[] = [];
  let start = 0;
  while (start < points.length) {
    if (points.length - start <= maxLength) {
      chunks.push(points.slice(start).join(""));
      break;
    }
    const window = points.slice(start, start + maxLength);
    let cut = -1;
    for (let i = window.length - 1; i > 0; i--) {
      if (window[i] === "\n" && window[i - 1] === "\n") { cut = i + 1; break; }
    }
    if (cut < 0) {
      for (let i = window.length - 1; i > 0; i--) {
        if (window[i] === "\n") { cut = i + 1; break; }
      }
    }
    if (cut < 0) {
      for (let i = window.length - 1; i > 0; i--) {
        if (window[i] === " ") { cut = i + 1; break; }
      }
    }
    if (cut <= 0) cut = maxLength;
    chunks.push(points.slice(start, start + cut).join(""));
    start += cut;
  }
  return chunks;
}

export type TelegramTransport = (
  method: string,
  payload: Record<string, unknown>,
  timeoutMs: number
) => Promise<{ ok: boolean; status: number; body: Record<string, unknown>; ambiguous?: boolean }>;

export function createTelegramTransport(
  token: string,
  fetchImpl: typeof fetch = fetch
): TelegramTransport {
  return async (method, payload, timeoutMs) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(`${TELEGRAM_API}/bot${token}/${method}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      let body: Record<string, unknown> = {};
      try {
        body = (await response.json()) as Record<string, unknown>;
      } catch { /* non-JSON error body */ }
      return { ok: response.ok, status: response.status, body };
    } catch (err) {
      // Network/timeout after the request was sent: delivery is ambiguous.
      const ambiguous = err instanceof Error && (err.name === "AbortError" || err.name === "TypeError");
      return { ok: false, status: 0, body: {}, ambiguous: !!ambiguous };
    } finally {
      clearTimeout(timer);
    }
  };
}

export type MessengerDeps = {
  token: string;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  now?: () => number;
};

export class Messenger {
  private transport: TelegramTransport;
  private sleepImpl: (ms: number) => Promise<void>;
  private lastProgressEditAt = new Map<string, number>();
  private now: () => number;

  constructor(deps: MessengerDeps) {
    this.transport = createTelegramTransport(deps.token, deps.fetchImpl);
    this.sleepImpl = deps.sleepImpl ?? sleep;
    this.now = deps.now ?? Date.now;
  }

  private async call(
    method: string,
    payload: Record<string, unknown>,
    opts: { retries?: number } = {}
  ): Promise<TelegramResult> {
    const maxRetries = opts.retries ?? 2;
    let last: TelegramResult | null = null;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const raw = await this.transport(method, payload, TELEGRAM_TIMEOUT_MS);
      if (raw.ambiguous) {
        return {
          ok: false,
          ambiguous: true,
          category: "ambiguous",
          description: "Telegram request timed out; delivery is ambiguous",
        };
      }
      const body = raw.body;
      if (body.ok) {
        return {
          ok: true,
          result: body.result as TelegramResult["result"],
          category: undefined,
        };
      }
      const description = typeof body.description === "string" ? body.description : "Telegram API error";
      const category = classifyTelegramError(raw.status, description);
      const result: TelegramResult = {
        ok: false,
        description,
        error_code: raw.status,
        parameters: body.parameters as TelegramResult["parameters"],
        category,
      };
      last = result;
      if (category === "not_modified") return { ...result, ok: true, category: "not_modified" };
      if (category === "rate_limited") {
        const wait = Math.min((result.parameters?.retry_after ?? 1) * 1000, 30000);
        if (attempt < maxRetries) {
          await this.sleepImpl(wait);
          continue;
        }
        return result;
      }
      if (category === "invalid_entities" && attempt === 0 && payload.parse_mode) {
        // Retry once as safe plain text: a refused entity must not cost
        // the user the reply.
        const plain = { ...payload };
        delete plain.parse_mode;
        const retry = await this.transport(method, plain, TELEGRAM_TIMEOUT_MS);
        if (retry.body.ok) {
          return { ok: true, result: retry.body.result as TelegramResult["result"] };
        }
        return {
          ok: false,
          description: typeof retry.body.description === "string" ? retry.body.description : description,
          error_code: retry.status,
          category: classifyTelegramError(retry.status, String(retry.body.description || "")),
        };
      }
      if (category === "transient" && attempt < maxRetries) {
        await this.sleepImpl(400 * 2 ** attempt);
        continue;
      }
      return result;
    }
    return last ?? { ok: false, category: "unknown", description: "Telegram API error" };
  }

  async sendMessage(
    chatId: number,
    text: string,
    opts: Record<string, unknown> = {}
  ): Promise<TelegramResult> {
    return this.call("sendMessage", { chat_id: chatId, text, ...opts });
  }

  async editMessageText(
    chatId: number,
    messageId: number,
    text: string,
    opts: Record<string, unknown> = {}
  ): Promise<TelegramResult> {
    return this.call("editMessageText", {
      chat_id: chatId,
      message_id: messageId,
      text,
      ...opts,
    });
  }

  async sendChatAction(chatId: number, action = "typing"): Promise<TelegramResult> {
    return this.call("sendChatAction", { chat_id: chatId, action }, { retries: 0 });
  }

  async sendReply(
    chatId: number,
    text: string,
    replyToMessageId: number,
    opts: Record<string, unknown> = {}
  ): Promise<TelegramResult> {
    return this.sendMessage(chatId, text, { reply_to_message_id: replyToMessageId, ...opts });
  }

  /**
   * Send a long answer: split at Telegram limits and send in order.
   * Returns the first message id when known.
   */
  async sendLongMessage(
    chatId: number,
    text: string,
    opts: Record<string, unknown> = {}
  ): Promise<TelegramResult[]> {
    const parts = splitTelegramText(text);
    const results: TelegramResult[] = [];
    for (const part of parts) {
      const result = await this.sendMessage(chatId, part, opts);
      results.push(result);
      if (!result.ok) break;
    }
    return results;
  }

  /**
   * Edit a progress message, throttled to at most one edit per interval.
   * Returns "throttled" when the edit was skipped (the caller keeps the
   * latest text for the final edit).
   */
  async editProgress(
    chatId: number,
    messageId: number,
    text: string,
    opts: Record<string, unknown> = {},
    throttleMs = 1500
  ): Promise<TelegramResult | "throttled"> {
    const key = `${chatId}:${messageId}`;
    const last = this.lastProgressEditAt.get(key) || 0;
    if (this.now() - last < throttleMs) return "throttled";
    this.lastProgressEditAt.set(key, this.now());
    return this.editMessageText(chatId, messageId, text, opts);
  }

  /** Generic Bot API call for read-only/admin operations (getChatMember, etc.). */
  async api(method: string, payload: Record<string, unknown> = {}): Promise<TelegramResult> {
    return this.call(method, payload, { retries: 0 });
  }
}
