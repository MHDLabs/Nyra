// Per-conversation coordination state machine (pure, testable).
// Durable Object storage holds coordination/turn state only; D1 remains
// the durable application data store.
export type TurnStatus = "active" | "queued" | "complete";

export type ConversationState = {
  conversationKey: string;
  activeTurnId: string | null;
  activeStatus: TurnStatus | null;
  activeJobId: string | null;
  seenUpdateIds: number[];
  pendingUpdateIds: number[];
  /** Generation bumped when group memory is cleared (stale-job guard). */
  generation: number;
};

export function emptyConversationState(conversationKey: string): ConversationState {
  return {
    conversationKey,
    activeTurnId: null,
    activeStatus: null,
    activeJobId: null,
    seenUpdateIds: [],
    pendingUpdateIds: [],
    generation: 0,
  };
}

export function isDuplicateUpdate(state: ConversationState, updateId: number): boolean {
  return state.seenUpdateIds.includes(updateId);
}

export function recordUpdate(state: ConversationState, updateId: number): ConversationState {
  if (state.seenUpdateIds.includes(updateId)) return state;
  return { ...state, seenUpdateIds: [...state.seenUpdateIds.slice(-999), updateId] };
}

/**
 * Try to own a turn. Returns owned=false when another turn is active or
 * queued; the update must then wait (pending) rather than race it.
 */
export function beginTurn(
  state: ConversationState,
  turnId: string
): { state: ConversationState; owned: boolean } {
  if (state.activeTurnId && state.activeStatus !== "complete") return { state, owned: false };
  return {
    state: { ...state, activeTurnId: turnId, activeStatus: "active", activeJobId: null },
    owned: true,
  };
}

/**
 * Atomically transition the active turn to a queued job. Only the owner
 * turn may transition; a completed turn cannot be re-queued, which is
 * what prevents a fast-path timeout from racing a queued continuation.
 */
export function transitionToQueue(
  state: ConversationState,
  turnId: string,
  jobId: string
): { state: ConversationState; ok: boolean } {
  if (state.activeTurnId !== turnId || state.activeStatus !== "active") return { state, ok: false };
  return {
    state: { ...state, activeStatus: "queued", activeJobId: jobId },
    ok: true,
  };
}

export function completeTurn(
  state: ConversationState,
  turnId: string
): { state: ConversationState; ok: boolean } {
  if (state.activeTurnId !== turnId) return { state, ok: false };
  return {
    state: {
      ...state,
      activeTurnId: null,
      activeStatus: null,
      activeJobId: null,
      pendingUpdateIds: [],
    },
    ok: true,
  };
}

/** Pending updates are drained in order after the active turn completes. */
export function pendingAfterCompletion(state: ConversationState): number[] {
  return [...state.pendingUpdateIds];
}

export function enqueuePending(
  state: ConversationState,
  updateId: number
): ConversationState {
  if (state.pendingUpdateIds.includes(updateId)) return state;
  return { ...state, pendingUpdateIds: [...state.pendingUpdateIds, updateId] };
}

export function bumpGeneration(state: ConversationState): ConversationState {
  return { ...state, generation: state.generation + 1 };
}
