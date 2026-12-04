// The one unified AI path: chat, memory extraction/consolidation,
// summaries and tool-call follow-up all go through runGroqTurn with the
// same fixed Groq adapter and model. Provider errors propagate to the
// caller; this module never overwrites stored memory or summaries —
// callers decide what to persist, and only on success.
import { groqChatCompletion, type ChatMessage, type GroqAdapterDeps, type GroqToolCall } from "./adapter.js";
import { configuredToolDefinitions, executeAgentTool, type ToolScope } from "../tools.js";

export type GroqTurnResult =
  | { kind: "answer"; text: string; usage: { in: number; out: number } | null; toolCallsExecuted: number }
  | {
      kind: "needs_continuation";
      text: string;
      toolCalls: GroqToolCall[];
      conversation: ChatMessage[];
      usage: { in: number; out: number } | null;
    };

export type GroqTurnOptions = {
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
  /** Maximum tool iterations per turn (default 3). */
  maxToolIterations?: number;
  /** When "defer", tool calls are returned without execution (fast path). */
  toolMode?: "execute" | "defer";
  toolScope?: ToolScope;
  /** Explicit memory-intent gate for memory tools (existing behaviour). */
  memoryIntentAllowed?: boolean;
  isGroup?: boolean;
  /** When false, no tool definitions are sent (memory/summary extraction). */
  toolsEnabled?: boolean;
};

const MAX_TOOL_CALLS_PER_BATCH = 4;

function isExplicitMemoryIntent(messages: readonly ChatMessage[]): boolean {
  const latest = [...messages].reverse().find((m) => m.role === "user");
  if (!latest || typeof latest.content !== "string") return false;
  return /\b(?:remember|forget|save\s+(?:this|that)\s+to\s+memory|delete\s+from\s+memory)\b|یادت|به\s+خاطر\s+بسپار|فراموش|از\s+حافظه\s+پاک/iu.test(latest.content);
}

export async function runGroqTurn(
  deps: GroqAdapterDeps,
  env: unknown,
  messages: ChatMessage[],
  options: GroqTurnOptions = {}
): Promise<GroqTurnResult> {
  const definitions = options.toolsEnabled === false
    ? []
    : configuredToolDefinitions(env as never, {
        allowReact: !!options.isGroup,
      });
  const conversation: ChatMessage[] = messages.map((m) => ({ ...m }));
  const maxIterations = options.maxToolIterations ?? 3;
  const memoryIntentAllowed = options.memoryIntentAllowed ?? isExplicitMemoryIntent(messages);
  let executed = 0;

  for (let iteration = 0; iteration <= maxIterations; iteration++) {
    const completion = await groqChatCompletion(deps, conversation, {
      tools: definitions,
      maxTokens: options.maxTokens ?? 2048,
      temperature: options.temperature ?? 0.7,
      timeoutMs: options.timeoutMs,
    });
    if (completion.toolCalls.length === 0) {
      return {
        kind: "answer",
        text: completion.content,
        usage: completion.usage,
        toolCallsExecuted: executed,
      };
    }
    if (options.toolMode === "defer") {
      conversation.push({
        role: "assistant",
        content: completion.content || null as unknown as string,
        tool_calls: completion.toolCalls.map((c) => ({
          id: c.id,
          name: c.name,
          arguments: c.arguments,
        })),
      } as ChatMessage);
      return {
        kind: "needs_continuation",
        text: completion.content,
        toolCalls: completion.toolCalls,
        conversation,
        usage: completion.usage,
      };
    }
    if (iteration === maxIterations) {
      throw new Error("Tool-call iteration limit reached");
    }
    const calls = completion.toolCalls.slice(0, MAX_TOOL_CALLS_PER_BATCH);
    conversation.push({
      role: "assistant",
      content: completion.content || null as unknown as string,
      tool_calls: calls.map((c) => ({ id: c.id, name: c.name, arguments: c.arguments })),
    } as ChatMessage);
    for (const call of calls) {
      let toolResult: string;
      try {
        if (call.name === "remember_fact" || call.name === "forget_fact") {
          if (!memoryIntentAllowed) throw new Error("Memory changes require an explicit user request");
          if (options.isGroup) throw new Error("Personal memory tools are unavailable in group chats");
        }
        toolResult = await executeAgentTool(
          env as never,
          options.toolScope,
          call.name,
          call.arguments
        );
        executed++;
      } catch (err) {
        toolResult = JSON.stringify({
          error: String(err instanceof Error ? err.message : err).slice(0, 240),
        });
      }
      conversation.push({ role: "tool", tool_call_id: call.id, content: toolResult });
    }
  }
  throw new Error("Agent execution ended without a final answer");
}
