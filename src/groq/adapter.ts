// One fixed Groq adapter. Every AI operation in Nyra uses this module
// with GROQ_MODEL_ID / GROQ_BASE_URL hardcoded: there is no provider
// selection, no model selection, and no cross-provider fallback.
// Key failover means another GROQ_API_KEYS entry for the same model.
import {
  GROQ_BASE_URL,
  GROQ_CHAT_COMPLETIONS_URL,
  GROQ_MAX_INPUT_IMAGES,
  GROQ_MODEL_ID,
  redactGroqKeys,
} from "./config.js";
import type { KeyOutcome } from "./key-manager-core.js";

export type ChatMessage = {
  role: "system" | "user" | "assistant" | "tool";
  content: string | Array<{ type: string; text?: string; image_url?: { url: string } }>;
  tool_calls?: GroqToolCall[];
  tool_call_id?: string;
  name?: string;
};

export type GroqToolCall = {
  id: string;
  name: string;
  /** Raw JSON arguments string from the model. */
  arguments: string;
};

export type GroqCompletion = {
  content: string;
  toolCalls: GroqToolCall[];
  usage: { in: number; out: number } | null;
};

export class GroqError extends Error {
  status: number | null;
  category: string;
  retryAfterMs: number | null;
  constructor(message: string, opts: { status?: number | null; category?: string; retryAfterMs?: number | null } = {}) {
    super(message);
    this.name = "GroqError";
    this.status = opts.status ?? null;
    this.category = opts.category ?? "unknown";
    this.retryAfterMs = opts.retryAfterMs ?? null;
  }
}

export class GroqTemporarilyUnavailable extends GroqError {
  retryAt: number | null;
  constructor(retryAt: number | null) {
    super(
      retryAt
        ? `Groq is temporarily unavailable; retry after ${new Date(retryAt).toISOString()}`
        : "Groq is temporarily unavailable: all API keys are cooling down",
      { status: 429, category: "rate_limited" }
    );
    this.name = "GroqTemporarilyUnavailable";
    this.retryAt = retryAt;
  }
}

export type KeyLeaseHandle = { leaseId: string; keyIndex: number };

export type KeyLeaseProvider = {
  /** Acquire the next eligible key lease, or null when none is eligible. */
  acquire: (attempted: readonly number[]) => Promise<KeyLeaseHandle | null>;
  report: (lease: KeyLeaseHandle, outcome: KeyOutcome) => Promise<void>;
  /** Earliest time any key becomes eligible again, or null. */
  earliestRetryAt: () => Promise<number | null>;
};

export type GroqAdapterDeps = {
  keys: readonly string[];
  keyLeases: KeyLeaseProvider;
  fetchImpl?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
};

function parseRetryAfter(headers: Headers): number | null {
  const raw = headers.get("retry-after");
  if (!raw) return null;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds, 3600) * 1000;
  const date = Date.parse(raw);
  if (Number.isFinite(date)) return Math.max(0, date - Date.now());
  return null;
}

function outcomeForStatus(status: number, retryAfterMs: number | null): KeyOutcome {
  if (status === 429) return { kind: "rate_limited", retryAfterMs: retryAfterMs ?? undefined };
  if (status === 401 || status === 403) return { kind: "unauthorized" };
  if (status === 400) return { kind: "invalid_request" };
  if (status >= 500) return { kind: "transient" };
  return { kind: "transient" };
}

function validateToolCalls(raw: unknown): GroqToolCall[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const calls: GroqToolCall[] = [];
  for (const item of raw) {
    const id = item?.id;
    const fn = item?.function;
    if (typeof id !== "string" || !id || id.length > 100) throw new GroqError("Malformed provider tool call", { category: "invalid_response" });
    if (!fn || typeof fn.name !== "string" || !fn.name) throw new GroqError("Malformed provider tool call", { category: "invalid_response" });
    if (seen.has(id)) throw new GroqError("Duplicate provider tool-call ID", { category: "invalid_response" });
    seen.add(id);
    calls.push({ id, name: fn.name, arguments: typeof fn.arguments === "string" ? fn.arguments : JSON.stringify(fn.arguments ?? {}) });
  }
  return calls;
}

/**
 * Validate image inputs against what the fixed model accepts (per Groq
 * docs, 2026-12-04: text+image input, max 3 images). Image parts beyond
 * the cap are dropped rather than failing the whole turn.
 */
export function sanitizeChatMessages(messages: readonly ChatMessage[]): ChatMessage[] {
  return messages.map((message) => {
    if (!Array.isArray(message.content)) return message;
    const images = message.content.filter((p) => p.type === "image_url");
    if (images.length <= GROQ_MAX_INPUT_IMAGES) return message;
    return {
      ...message,
      content: [
        ...message.content.filter((p) => p.type !== "image_url"),
        ...images.slice(0, GROQ_MAX_INPUT_IMAGES),
      ],
    };
  });
}

async function doCompletion(
  deps: GroqAdapterDeps,
  lease: KeyLeaseHandle,
  messages: readonly ChatMessage[],
  options: { tools?: unknown[]; maxTokens?: number; temperature?: number; timeoutMs: number }
): Promise<GroqCompletion> {
  const key = deps.keys[lease.keyIndex];
  if (!key) throw new GroqError("No API key for leased index", { category: "invalid_configuration" });
  const fetchImpl = deps.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs);
  let response: Response;
  try {
    response = await fetchImpl(GROQ_CHAT_COMPLETIONS_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + key,
      },
      body: JSON.stringify({
        model: GROQ_MODEL_ID,
        messages: sanitizeChatMessages(messages),
        ...(options.tools && options.tools.length ? { tools: options.tools, tool_choice: "auto" } : {}),
        max_tokens: options.maxTokens ?? 2048,
        temperature: options.temperature ?? 0.7,
      }),
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new GroqError("Groq request timed out", { category: "timeout" });
    }
    throw new GroqError("Groq network error", { category: "network" });
  } finally {
    clearTimeout(timer);
  }
  const retryAfterMs = parseRetryAfter(response.headers);
  if (!response.ok) {
    let detail = "";
    try {
      const body = await response.text();
      detail = body.slice(0, 300);
    } catch { /* ignore */ }
    const outcome = outcomeForStatus(response.status, retryAfterMs);
    const error = new GroqError(
      redactGroqKeys(`Groq request failed (HTTP ${response.status})${detail ? ": " + detail : ""}`, deps.keys),
      { status: response.status, category: response.status === 429 ? "rate_limited" : response.status === 400 ? "invalid_request" : response.status === 401 || response.status === 403 ? "unauthorized" : "provider_error", retryAfterMs }
    );
    (error as unknown as { keyOutcome: KeyOutcome }).keyOutcome = outcome;
    throw error;
  }
  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new GroqError("Groq returned an unreadable response", { category: "invalid_response" });
  }
  const choice = (data as { choices?: Array<{ message?: { content?: unknown; tool_calls?: unknown } }> }).choices?.[0];
  const message = choice?.message ?? {};
  const content = typeof message.content === "string" ? message.content : "";
  const toolCalls = validateToolCalls(message.tool_calls);
  const usageRaw = (data as { usage?: { prompt_tokens?: number; completion_tokens?: number } }).usage;
  return {
    content,
    toolCalls,
    usage: usageRaw
      ? { in: Number(usageRaw.prompt_tokens || 0), out: Number(usageRaw.completion_tokens || 0) }
      : null,
  };
}

/**
 * One logical Groq attempt: at most one pass over the configured key set.
 * 429/5xx/timeout rotate to the next eligible key; 401/403 quarantine;
 * 400 is returned immediately without wasting keys. Network calls happen
 * outside any Durable Object critical section (the lease provider only
 * coordinates indexes).
 */
export async function groqChatCompletion(
  deps: GroqAdapterDeps,
  messages: readonly ChatMessage[],
  options: { tools?: unknown[]; maxTokens?: number; temperature?: number; timeoutMs?: number } = {}
): Promise<GroqCompletion> {
  if (deps.keys.length === 0) {
    throw new GroqError("GROQ_API_KEYS is not configured", { status: null, category: "invalid_configuration" });
  }
  const timeoutMs = options.timeoutMs ?? 120000;
  const attempted: number[] = [];
  let lastError: GroqError | null = null;
  for (let pass = 0; pass < deps.keys.length; pass++) {
    const lease = await deps.keyLeases.acquire(attempted);
    if (!lease) break;
    attempted.push(lease.keyIndex);
    try {
      const result = await doCompletion(deps, lease, messages, { ...options, timeoutMs });
      await deps.keyLeases.report(lease, { kind: "success" });
      return result;
    } catch (err) {
      const groqErr = err instanceof GroqError ? err : new GroqError(String(err), { category: "unknown" });
      lastError = groqErr;
      const outcome: KeyOutcome | undefined = (groqErr as unknown as { keyOutcome?: KeyOutcome }).keyOutcome;
      if (outcome) await deps.keyLeases.report(lease, outcome);
      else await deps.keyLeases.report(lease, { kind: "transient" });
      // Invalid requests must not consume the remaining keys.
      if (groqErr.category === "invalid_request" || groqErr.status === 400) throw groqErr;
      // Otherwise continue to the next eligible key (one pass only).
    }
  }
  if (lastError && (lastError.status === 429 || lastError.category === "rate_limited")) {
    const retryAt = await deps.keyLeases.earliestRetryAt();
    throw new GroqTemporarilyUnavailable(retryAt);
  }
  if (lastError) throw lastError;
  const retryAt = await deps.keyLeases.earliestRetryAt();
  throw new GroqTemporarilyUnavailable(retryAt);
}

export { GROQ_BASE_URL, GROQ_MODEL_ID };
