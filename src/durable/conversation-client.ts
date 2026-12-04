// Conversation Durable Object client.
//
// The ConversationDO serializes turns for one conversation. When the
// CONVERSATION_DO binding is not configured (local/dev, or a binding
// rollout that lags the code), this client degrades to a no-op so the
// webhook and queue paths keep working on the D1-backed leases and
// processed_updates dedup. The DO is coordination only: D1 remains the
// durable store for users/chats/messages/memory.
//
// Scope of the DO lock: the DO turn is held only for the duration of a
// webhook fast-path attempt. When the attempt ends (completed or
// queued), the turn is released via /complete; the queued job is then
// owned by the D1 lease/pending-row machinery, which is the atomic
// fast-to-Queue boundary. The DO's /transition-to-queue endpoint is
// available for a future consumer-side integration where the queue
// consumer itself holds the DO turn; it is not wired yet, and the
// webhook must not leave a turn in "queued" state without a consumer
// that completes it.
import type { NyraEnv } from "../../types/env.js";

export type ConversationTurnResult =
  | { ok: true; turnId: string }
  | { ok: false; reason: "busy" | "duplicate" };

function doNamespace(env: NyraEnv): DurableObjectNamespace | null {
  const ns = (env as Record<string, unknown>).CONVERSATION_DO;
  return ns && typeof ns === "object" && typeof (ns as DurableObjectNamespace).idFromName === "function"
    ? (ns as DurableObjectNamespace)
    : null;
}

function stubFor(env: NyraEnv, conversationKey: string): DurableObjectStub | null {
  const ns = doNamespace(env);
  if (!ns) return null;
  try {
    return ns.get(ns.idFromName(conversationKey));
  } catch {
    return null;
  }
}

export async function beginConversationTurn(
  env: NyraEnv,
  conversationKey: string,
  updateId: number
): Promise<ConversationTurnResult> {
  const stub = stubFor(env, conversationKey);
  const turnId = "turn-" + updateId;
  if (!stub) return { ok: true, turnId };
  try {
    const res = await stub.fetch("https://do/begin", {
      method: "POST",
      body: JSON.stringify({ conversationKey, turnId }),
    });
    const data = (await res.json().catch(() => null)) as { owned?: boolean } | null;
    if (data?.owned) return { ok: true, turnId };
    return { ok: false, reason: "busy" };
  } catch {
    // A DO failure must never block delivery: the D1 lease/dedup path
    // below remains authoritative.
    return { ok: true, turnId };
  }
}

export async function completeConversationTurn(
  env: NyraEnv,
  conversationKey: string,
  turnId: string,
  outcome: "completed" | "queued"
): Promise<void> {
  const stub = stubFor(env, conversationKey);
  if (!stub) return;
  try {
    await stub.fetch("https://do/complete", {
      method: "POST",
      body: JSON.stringify({ conversationKey, turnId, outcome }),
    });
  } catch {
    // Best effort; D1 state is authoritative.
  }
}
