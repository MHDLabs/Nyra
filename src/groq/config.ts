// Fixed Groq configuration. The provider, model and base URL are constants
// in source: they must not be configurable from D1, KV, Telegram commands,
// the admin panel, or Worker variables.
export const GROQ_PROVIDER = "groq";
export const GROQ_MODEL_ID = "qwen/qwen3.8-27b";
export const GROQ_BASE_URL = "https://api.groq.com/openai/v1";
export const GROQ_CHAT_COMPLETIONS_URL = GROQ_BASE_URL + "/chat/completions";
export const GROQ_CONTEXT_WINDOW = 131072;
export const GROQ_MAX_OUTPUT_TOKENS = 16384;
export const GROQ_MAX_INPUT_IMAGES = 3;

/** Error thrown when GROQ_API_KEYS is missing or malformed. No key material. */
export class GroqConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GroqConfigError";
  }
}

function isPlausibleKey(value: string): boolean {
  // Groq keys are opaque bearer tokens (gsk_...). Reject whitespace/control
  // characters and implausibly short values; never log the value itself.
  return value.length >= 20 && /^[^\s\x00-\x1f\x7f]+$/.test(value);
}

/**
 * Parse GROQ_API_KEYS: comma- or newline-delimited, whitespace trimmed,
 * empty entries discarded. A non-empty malformed entry is rejected safely
 * (the whole configuration is invalid) instead of being silently skipped,
 * so a typo cannot silently reduce the key set.
 */
export function parseGroqApiKeys(raw: unknown): string[] {
  if (typeof raw !== "string" || !raw.trim()) {
    throw new GroqConfigError("GROQ_API_KEYS is not configured");
  }
  const keys = raw
    .split(/[\n,]+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (keys.length === 0) {
    throw new GroqConfigError("GROQ_API_KEYS is not configured");
  }
  for (let i = 0; i < keys.length; i++) {
    if (!isPlausibleKey(keys[i])) {
      throw new GroqConfigError(`GROQ_API_KEYS entry ${i + 1} is malformed`);
    }
  }
  return keys;
}

/** Parse keys when present; return null instead of throwing (status paths). */
export function tryParseGroqApiKeys(raw: unknown): string[] | null {
  try {
    return parseGroqApiKeys(raw);
  } catch {
    return null;
  }
}

/**
 * Opaque fingerprint of a key set, for detecting configuration changes
 * without ever persisting or logging key material. Uses SHA-256 when
 * available; falls back to a non-cryptographic hash only for change
 * detection (never for secrecy).
 */
export async function fingerprintKeySet(keys: readonly string[]): Promise<string> {
  const joined = keys.join("\n");
  try {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(joined));
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  } catch {
    let hash = 0x811c9dc5;
    for (let i = 0; i < joined.length; i++) {
      hash ^= joined.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    return "fnv1a:" + (hash >>> 0).toString(16);
  }
}

/** Redact any configured key material from a message (defence in depth). */
export function redactGroqKeys(text: string, keys: readonly string[]): string {
  let out = String(text || "");
  for (const key of keys) {
    if (key) out = out.split(key).join("[REDACTED]");
  }
  return out
    .replace(/\bgsk_[A-Za-z0-9_-]{10,}\b/g, "[REDACTED]")
    .replace(/Bearer\s+[^\s"'<>]+/gi, "Bearer [REDACTED]");
}
