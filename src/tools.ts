// One internal tool registry for the fixed Groq model. Every tool defines
// a stable name, JSON Schema, authorization scope, timeout, output limit,
// and read-only/mutating behaviour. Model arguments are validated against
// the schema and authorization is enforced server-side before execution.
// Tool output is untrusted data, never instructions.
//
// web_fetch is deliberately NOT registered: arbitrary model-chosen URLs
// cannot be protected against DNS rebinding with Workers fetch (the
// resolved address cannot be pinned between validation and connection),
// so the capability is disabled rather than claimed protected. web_search
// only fetches hardcoded search-engine hosts and never fetches
// model-chosen URLs.
import { truncate, containsPhrase, now, sanitizeMemoryFact } from "./utils.js";
import { searchWeb, isWebSearchAvailable } from "./websearch.js";

export const MAX_TOOL_RESULT = 7000;

export type ToolScope =
  | { kind: "personal"; userId: number }
  | { kind: "group"; userId: number; chatId: number; messageId: number }
  | { kind: "system"; userId: number };

export type ToolDefinition = {
  name: string;
  description: string;
  parameters: {
    type: "object";
    properties: Record<string, { type: string; description?: string; enum?: string[] }>;
    required: string[];
    additionalProperties: false;
  };
  /** Maximum argument string length per property. */
  maxArgLength: Record<string, number>;
  readOnly: boolean;
  mutating: boolean;
  timeoutMs: number;
  /** Tool kinds allowed in this scope; memory tools are personal-only. */
  allowedScopes: Array<ToolScope["kind"]>;
};

export const TOOL_REGISTRY: ToolDefinition[] = [
  {
    name: "web_search",
    description: "Search the live web for current information. Use for up-to-date facts and cite returned URLs.",
    parameters: {
      type: "object",
      properties: { query: { type: "string", description: "Specific search query" } },
      required: ["query"],
      additionalProperties: false,
    },
    maxArgLength: { query: 300 },
    readOnly: true,
    mutating: false,
    timeoutMs: 7000,
    allowedScopes: ["personal", "group", "system"],
  },
  {
    name: "remember_fact",
    description: "Persist a fact the user explicitly asked Nyra to remember, scoped to their own account.",
    parameters: {
      type: "object",
      properties: { fact: { type: "string" } },
      required: ["fact"],
      additionalProperties: false,
    },
    maxArgLength: { fact: 300 },
    readOnly: false,
    mutating: true,
    timeoutMs: 10000,
    allowedScopes: ["personal"],
  },
  {
    name: "forget_fact",
    description: "Forget one matching stored fact the user explicitly asked to remove. Ask for clarification if multiple facts match.",
    parameters: {
      type: "object",
      properties: { query: { type: "string" } },
      required: ["query"],
      additionalProperties: false,
    },
    maxArgLength: { query: 120 },
    readOnly: false,
    mutating: true,
    timeoutMs: 10000,
    allowedScopes: ["personal"],
  },
  {
    name: "react_to_message",
    description: "Set a Telegram emoji reaction on the user's message in a group when they addressed you. Choose one fitting emoji from the allowed set.",
    parameters: {
      type: "object",
      properties: { emoji: { type: "string", description: "A single Telegram reaction emoji such as 👍 ❤️ 😂 🔥 🎉 🙏 👌" } },
      required: ["emoji"],
      additionalProperties: false,
    },
    maxArgLength: { emoji: 16 },
    readOnly: false,
    mutating: true,
    timeoutMs: 10000,
    allowedScopes: ["group"],
  },
];

export function getToolDefinition(name: string): ToolDefinition | undefined {
  return TOOL_REGISTRY.find((tool) => tool.name === name);
}

/** Minimal JSON-Schema validation for the registry's flat string schemas. */
export function validateToolArguments(definition: ToolDefinition, raw: unknown): Record<string, string> {
  let args: unknown;
  try {
    args = typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch {
    throw new Error("Invalid tool arguments");
  }
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    throw new Error("Arguments must be an object");
  }
  const record = args as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!(key in definition.parameters.properties)) throw new Error("Unexpected argument");
  }
  const out: Record<string, string> = {};
  for (const key of definition.parameters.required) {
    const value = record[key];
    if (typeof value !== "string" || !value.trim()) throw new Error("Missing or invalid " + key);
    const max = definition.maxArgLength[key] ?? 300;
    if (value.length > max) throw new Error("Tool argument is too long");
    out[key] = value;
  }
  return out;
}

function bounded(value: string, max: number): string {
  return value.trim().slice(0, max);
}

async function webSearch(_env: unknown, args: Record<string, string>): Promise<string> {
  const data = await searchWeb(args.query);
  const results = (data.results || []).map((r) => ({
    title: bounded(r.title, 200),
    url: bounded(r.url, 1000),
    snippet: bounded(r.snippet, 700),
    source: bounded(r.source, 40) || "web",
  }));
  return JSON.stringify({ query: data.query, results, engines: data.engines || [] });
}

async function remember(env: any, userId: number, args: Record<string, string>): Promise<string> {
  const { parseMemoryData, serializeMemoryData } = await import("./memory.js");
  const clean = sanitizeMemoryFact(bounded(args.fact, 300));
  if (!clean || clean.length < 2) throw new Error("Memory fact is too short");
  const row = await env.DB.prepare("SELECT memory_data, memory_mode FROM users WHERE telegram_id = ?").bind(userId).first();
  if (!row) throw new Error("User profile not found");
  if (row.memory_mode === "none") throw new Error("Memory is disabled for this user");
  const memory = parseMemoryData(row.memory_data);
  const original = row.memory_data || "{}";
  const facts = Array.isArray(memory.explicit_facts) ? memory.explicit_facts : [];
  if (!facts.some((item) => String(item).toLowerCase() === clean.toLowerCase())) facts.push(clean);
  memory.explicit_facts = facts.slice(-20);
  memory.last_updated = now();
  const result = await env.DB.prepare("UPDATE users SET memory_data = ?, updated_at = ? WHERE telegram_id = ? AND memory_data = ?")
    .bind(serializeMemoryData(memory), now(), userId, original).run();
  if (!result || !result.meta || result.meta.changes !== 1) throw new Error("Memory write was not confirmed");
  const saved = await env.DB.prepare("SELECT memory_data FROM users WHERE telegram_id = ?").bind(userId).first();
  const verified = parseMemoryData(saved && saved.memory_data);
  if (!Array.isArray(verified.explicit_facts) || !verified.explicit_facts.some((item) => String(item).toLowerCase() === clean.toLowerCase())) {
    throw new Error("Memory write could not be verified");
  }
  return JSON.stringify({ saved: true, fact: clean });
}

async function forget(env: any, userId: number, args: Record<string, string>): Promise<string> {
  const { parseMemoryData, serializeMemoryData } = await import("./memory.js");
  const needle = bounded(args.query, 120);
  const row = await env.DB.prepare("SELECT memory_data FROM users WHERE telegram_id = ?").bind(userId).first();
  if (!row) throw new Error("User profile not found");
  const memory = parseMemoryData(row.memory_data);
  const original = row.memory_data || "{}";
  const locations: Array<{ field: string; item: unknown }> = [];
  for (const field of ["explicit_facts", "interests", "tools", "projects"]) {
    if (Array.isArray(memory[field])) {
      for (const item of memory[field]) {
        if (containsPhrase(String(item), needle)) locations.push({ field, item });
      }
    }
  }
  for (const field of ["preferred_name", "communication_style"]) {
    if (memory[field] && containsPhrase(String(memory[field]), needle)) locations.push({ field, item: memory[field] });
  }
  if (locations.length !== 1) {
    return JSON.stringify({ deleted: false, clarification_required: locations.length > 1, matches: locations.length });
  }
  const match = locations[0];
  const currentField = memory[match.field];
  if (Array.isArray(currentField)) memory[match.field] = currentField.filter((item) => item !== match.item);
  else delete memory[match.field];
  memory.last_updated = now();
  const result = await env.DB.prepare("UPDATE users SET memory_data = ?, updated_at = ? WHERE telegram_id = ? AND memory_data = ?")
    .bind(serializeMemoryData(memory), now(), userId, original).run();
  if (!result || !result.meta || result.meta.changes !== 1) throw new Error("Memory deletion was not confirmed");
  const saved = await env.DB.prepare("SELECT memory_data FROM users WHERE telegram_id = ?").bind(userId).first();
  const verified = parseMemoryData(saved && saved.memory_data);
  const verifiedField: unknown = verified[match.field];
  const stillPresent = Array.isArray(verifiedField)
    ? verifiedField.some((item) => containsPhrase(String(item), needle))
    : !!(verifiedField && containsPhrase(String(verifiedField), needle));
  if (stillPresent) throw new Error("Memory deletion could not be verified");
  return JSON.stringify({ deleted: true, fact: match.item });
}

async function reactToMessage(env: any, args: Record<string, string>, scope: ToolScope): Promise<string> {
  if (scope.kind !== "group") throw new Error("Reaction context unavailable");
  const emoji = String(args.emoji || "").trim();
  if (!emoji) throw new Error("Missing emoji");
  const { tg } = await import("./telegram.js");
  const result = await tg(env, "setMessageReaction", {
    chat_id: scope.chatId,
    message_id: scope.messageId,
    reaction: [{ type: "emoji", emoji }],
    is_big: false,
  });
  if (!result || !result.ok) {
    throw new Error((result && result.description) || "setMessageReaction failed");
  }
  return JSON.stringify({ ok: true, emoji });
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, name: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`Tool ${name} timed out`)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * Execute one registered tool with schema validation and scope
 * authorization. Unknown tools (including web_fetch and any
 * model-invented name) are rejected. A model-provided group/chat id is
 * never trusted: the scope is supplied by server code.
 */
export async function executeAgentTool(
  env: any,
  scope: ToolScope | number | undefined,
  name: string,
  rawArgs: unknown
): Promise<string> {
  const definition = getToolDefinition(name);
  if (!definition) throw new Error("Tool is not permitted");
  const resolvedScope: ToolScope =
    typeof scope === "number"
      ? { kind: "personal", userId: scope }
      : scope ?? { kind: "personal", userId: 0 };
  if (!definition.allowedScopes.includes(resolvedScope.kind)) {
    throw new Error("Tool is not permitted in this conversation scope");
  }
  const args = validateToolArguments(definition, rawArgs);
  let output: string;
  if (name === "web_search") output = await withTimeout(webSearch(env, args), definition.timeoutMs, name);
  else if (name === "remember_fact") output = await withTimeout(remember(env, resolvedScope.userId, args), definition.timeoutMs, name);
  else if (name === "forget_fact") output = await withTimeout(forget(env, resolvedScope.userId, args), definition.timeoutMs, name);
  else if (name === "react_to_message") output = await withTimeout(reactToMessage(env, args, resolvedScope), definition.timeoutMs, name);
  else throw new Error("Tool is not permitted");
  return String(output).slice(0, MAX_TOOL_RESULT);
}

/** Backwards-compatible overload used by prefix intents (personal scope). */
export async function executeAgentToolForUser(env: any, userId: number, name: string, rawArgs: unknown): Promise<string> {
  return executeAgentTool(env, { kind: "personal", userId }, name, rawArgs);
}

export async function handleExplicitMemoryIntent(env: any, userId: number, text: string) {
  const value = String(text || "").trim().slice(0, 400);
  if (!value) return null;

  function stripPrefix(input: string, prefixes: string[]): string | null {
    const lower = input.toLowerCase();
    for (const p of prefixes) {
      if (lower.startsWith(p)) {
        const rest = input.slice(p.length).replace(/^[\s:،\-]+/, "").trim();
        return rest || null;
      }
    }
    if (lower.startsWith("please ")) {
      return stripPrefix(input.slice(7).trim(), prefixes);
    }
    return null;
  }

  const rememberPrefixes = [
    "remember that ", "remember ", "don't forget that ", "dont forget that ",
    "یادت باشه ", "به خاطر بسپار ", "اینو یادت بمونه ", "این را یادت بمونه ",
  ];
  const fact = stripPrefix(value, rememberPrefixes);
  if (fact) {
    try {
      const result = JSON.parse(await executeAgentTool(env, { kind: "personal", userId }, "remember_fact", { fact: fact.slice(0, 300) }));
      return result.saved ? { handled: true, text: "یادم می‌ماند: " + result.fact } : { handled: true, text: "نتوانستم این مورد را ذخیره کنم." };
    } catch (err) {
      return { handled: true, text: (err as Error).message === "Memory is disabled for this user" ? "حافظه خاموش است؛ آن را از تنظیمات روشن کن." : "ذخیرهٔ این مورد ناموفق بود. دوباره تلاش کن." };
    }
  }

  const forgetPrefixes = [
    "forget that ", "forget ", "delete from memory ",
    "یادت نباشه ", "فراموش کن ", "از حافظه پاک کن ",
  ];
  const query = stripPrefix(value, forgetPrefixes);
  if (query) {
    try {
      const result = JSON.parse(await executeAgentTool(env, { kind: "personal", userId }, "forget_fact", { query: query.slice(0, 120) }));
      if (result.deleted) return { handled: true, text: "از حافظه پاک شد." };
      return { handled: true, text: result.matches ? "چند مورد پیدا شد. دقیقاً بگو کدام را پاک کنم." : "موردی با این مشخصات در حافظه نبود." };
    } catch {
      return { handled: true, text: "حذف از حافظه ناموفق بود." };
    }
  }
  return null;
}

/** Web search is always available (built-in, no API key). */
export function isWebSearchConfigured(_env: unknown): boolean {
  return isWebSearchAvailable();
}

/** Build the Groq tool list for the current Telegram context. */
export function configuredToolDefinitions(_env: unknown, options: { allowReact?: boolean } = {}) {
  return TOOL_REGISTRY
    .filter((tool) => tool.name !== "react_to_message" || options.allowReact === true)
    .map((tool) => ({
      type: "function",
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
        strict: true,
      },
    }));
}

/** Backwards-compatible alias for the previous (provider, env, options) shape. */
export function configuredToolDefinitionsLegacy(_provider: unknown, env: unknown, options: { allowReact?: boolean } = {}) {
  return configuredToolDefinitions(env, options);
}

export { TOOL_REGISTRY as AGENT_TOOLS };
