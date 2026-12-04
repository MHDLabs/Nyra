// Durable Object wrappers. These classes only coordinate: they never
// hold API keys, never proxy Groq/Telegram traffic, and keep critical
// sections short (one storage read + one write per RPC, no network calls
// inside). The Workers runtime serializes requests to a DO instance by
// default (no allowConcurrency), which makes each RPC atomic.
import {
  acquireKey,
  configureKeyManager,
  emptyKeyManagerState,
  earliestRetryAt,
  reportKeyResult,
  type KeyManagerState,
  type KeyOutcome,
} from "../groq/key-manager-core.js";
import {
  beginTurn,
  bumpGeneration,
  completeTurn,
  emptyConversationState,
  enqueuePending,
  isDuplicateUpdate,
  recordUpdate,
  transitionToQueue,
  type ConversationState,
} from "./conversation-core.js";

type DoState = {
  storage: {
    get: (key: string) => Promise<unknown>;
    put: (key: string, value: unknown) => Promise<void>;
  };
};

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  try {
    const body = await request.json();
    return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Globally named key coordinator. One instance serves all conversations. */
export class GroqKeyManagerDO {
  private state: DoState;
  constructor(state: DoState) {
    this.state = state;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const body = await readJson(request);
    const now = Date.now();
    const stored = (await this.state.storage.get("state")) as KeyManagerState | undefined;
    let state = stored ?? emptyKeyManagerState();

    if (url.pathname === "/configure") {
      const fingerprint = typeof body.fingerprint === "string" ? body.fingerprint : "";
      const count = Number(body.count) || 0;
      state = configureKeyManager(state, fingerprint, count, now);
      await this.state.storage.put("state", state);
      return jsonResponse({ ok: true, keyCount: state.keyCount });
    }
    if (url.pathname === "/acquire") {
      const attempted = Array.isArray(body.attempted) ? (body.attempted as number[]) : [];
      const { state: next, lease } = acquireKey(state, now, attempted);
      await this.state.storage.put("state", next);
      if (!lease) {
        return jsonResponse({
          ok: false,
          earliestRetryAt: earliestRetryAt(next, now),
        });
      }
      return jsonResponse({ ok: true, leaseId: lease.leaseId, keyIndex: lease.keyIndex });
    }
    if (url.pathname === "/report") {
      const leaseId = typeof body.leaseId === "string" ? body.leaseId : "";
      const outcome = body.outcome as KeyOutcome | undefined;
      if (!leaseId || !outcome || typeof outcome.kind !== "string") {
        return jsonResponse({ ok: false, error: "invalid report" }, 400);
      }
      state = reportKeyResult(state, leaseId, outcome, now);
      await this.state.storage.put("state", state);
      return jsonResponse({ ok: true });
    }
    if (url.pathname === "/earliest-retry") {
      return jsonResponse({ ok: true, earliestRetryAt: earliestRetryAt(state, now) });
    }
    return jsonResponse({ ok: false, error: "unknown path" }, 404);
  }
}

/** One instance per conversation (chat id, plus thread id where required). */
export class ConversationDO {
  private state: DoState;
  constructor(state: DoState) {
    this.state = state;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const body = await readJson(request);
    const stored = (await this.state.storage.get("state")) as ConversationState | undefined;
    const key = typeof body.conversationKey === "string" ? body.conversationKey : "unknown";
    let state = stored ?? emptyConversationState(key);

    const save = async () => {
      await this.state.storage.put("state", state);
    };

    if (url.pathname === "/is-duplicate") {
      const updateId = Number(body.updateId);
      return jsonResponse({ duplicate: isDuplicateUpdate(state, updateId) });
    }
    if (url.pathname === "/record") {
      state = recordUpdate(state, Number(body.updateId));
      await save();
      return jsonResponse({ ok: true });
    }
    if (url.pathname === "/begin") {
      const turnId = String(body.turnId || "");
      const result = beginTurn(state, turnId);
      state = result.state;
      await save();
      return jsonResponse({ owned: result.owned });
    }
    if (url.pathname === "/transition-to-queue") {
      const result = transitionToQueue(state, String(body.turnId || ""), String(body.jobId || ""));
      state = result.state;
      await save();
      return jsonResponse({ ok: result.ok });
    }
    if (url.pathname === "/complete") {
      const result = completeTurn(state, String(body.turnId || ""));
      const pending = [...state.pendingUpdateIds];
      state = result.state;
      await save();
      return jsonResponse({ ok: result.ok, pending });
    }
    if (url.pathname === "/enqueue-pending") {
      state = enqueuePending(state, Number(body.updateId));
      await save();
      return jsonResponse({ ok: true });
    }
    if (url.pathname === "/bump-generation") {
      state = bumpGeneration(state);
      await save();
      return jsonResponse({ ok: true, generation: state.generation });
    }
    if (url.pathname === "/status") {
      return jsonResponse({
        activeTurnId: state.activeTurnId,
        activeStatus: state.activeStatus,
        activeJobId: state.activeJobId,
        generation: state.generation,
        pendingUpdateIds: state.pendingUpdateIds,
      });
    }
    return jsonResponse({ ok: false, error: "unknown path" }, 404);
  }
}
