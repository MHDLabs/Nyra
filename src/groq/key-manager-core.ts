// Pure Groq key-coordination state machine. No I/O, no key material:
// only key indexes, opaque fingerprints, cooldowns, health and leases.
// The Durable Object wrapper (key-manager-do.ts) persists this state;
// unit tests exercise this core directly with an injectable clock.

export type KeyOutcome =
  | { kind: "success" }
  | { kind: "rate_limited"; retryAfterMs?: number }
  | { kind: "unauthorized" }
  | { kind: "transient" }
  | { kind: "invalid_request" };

export type KeyLease = {
  leaseId: string;
  keyIndex: number;
  issuedAt: number;
  /** Fingerprint of the key set this lease belongs to. */
  keySetFingerprint: string;
};

export type KeyManagerState = {
  keySetFingerprint: string;
  keyCount: number;
  /** Next index to try (round-robin cursor). */
  cursor: number;
  /** Cooldown deadline per key index (ms since epoch). */
  cooldownUntil: Record<number, number>;
  /** Quarantined key indexes (401/403) until the key set changes. */
  quarantined: number[];
  /** Outstanding leases by lease ID. */
  leases: Record<string, KeyLease>;
  leaseCounter: number;
};

export function emptyKeyManagerState(): KeyManagerState {
  return {
    keySetFingerprint: "",
    keyCount: 0,
    cursor: 0,
    cooldownUntil: {},
    quarantined: [],
    leases: {},
    leaseCounter: 0,
  };
}

/**
 * Configure (or reconfigure) the manager for a key set. A changed
 * fingerprint safely resets all stale health metadata: cooldowns and
 * quarantines belong to a previous key set and must not carry over.
 */
export function configureKeyManager(
  state: KeyManagerState,
  keySetFingerprint: string,
  keyCount: number,
  now: number
): KeyManagerState {
  if (keySetFingerprint !== state.keySetFingerprint) {
    return {
      keySetFingerprint,
      keyCount,
      cursor: 0,
      cooldownUntil: {},
      quarantined: [],
      leases: {},
      leaseCounter: state.leaseCounter,
    };
  }
  return { ...state, keyCount };
}

export function earliestRetryAt(state: KeyManagerState, now: number): number | null {
  let earliest: number | null = null;
  for (let i = 0; i < state.keyCount; i++) {
    if (state.quarantined.includes(i)) continue;
    const until = state.cooldownUntil[i] || 0;
    if (until > now && (earliest === null || until < earliest)) earliest = until;
  }
  return earliest;
}

function isEligible(state: KeyManagerState, index: number, now: number): boolean {
  if (state.quarantined.includes(index)) return false;
  return (state.cooldownUntil[index] || 0) <= now;
}

/**
 * Atomically acquire the next eligible key (round-robin from the cursor).
 * Returns null when no key is eligible; the caller reports the earliest
 * retry time from earliestRetryAt() instead of hammering Groq.
 * `attempted` indexes are skipped within one logical attempt so a single
 * attempt makes at most one pass over the key set.
 */
export function acquireKey(
  state: KeyManagerState,
  now: number,
  attempted: readonly number[] = []
): { state: KeyManagerState; lease: KeyLease | null } {
  if (state.keyCount <= 0) return { state, lease: null };
  for (let step = 0; step < state.keyCount; step++) {
    const index = (state.cursor + step) % state.keyCount;
    if (attempted.includes(index) || !isEligible(state, index, now)) continue;
    const leaseId = `lease-${state.leaseCounter + 1}`;
    const lease: KeyLease = {
      leaseId,
      keyIndex: index,
      issuedAt: now,
      keySetFingerprint: state.keySetFingerprint,
    };
    return {
      state: {
        ...state,
        cursor: (index + 1) % state.keyCount,
        leaseCounter: state.leaseCounter + 1,
        leases: { ...state.leases, [leaseId]: lease },
      },
      lease,
    };
  }
  return { state, lease: null };
}

/**
 * Report a lease result. Stale results (unknown lease ID, or a lease from
 * an older key-set fingerprint) are ignored and must never overwrite
 * newer key state. Reporting consumes the lease.
 */
export function reportKeyResult(
  state: KeyManagerState,
  leaseId: string,
  outcome: KeyOutcome,
  now: number
): KeyManagerState {
  const lease = state.leases[leaseId];
  if (!lease) return state;
  if (lease.keySetFingerprint !== state.keySetFingerprint) {
    const { [leaseId]: _dropped, ...rest } = state.leases;
    return { ...state, leases: rest };
  }
  const { [leaseId]: _consumed, ...leases } = state.leases;
  const next: KeyManagerState = { ...state, leases };
  switch (outcome.kind) {
    case "success": {
      const cooldownUntil = { ...next.cooldownUntil };
      delete cooldownUntil[lease.keyIndex];
      return { ...next, cooldownUntil };
    }
    case "rate_limited": {
      // Cooldown only this key. Retry-After is honoured when present;
      // otherwise a conservative default. Rate limiting never quarantines.
      const delay = Math.max(0, outcome.retryAfterMs ?? 1000);
      return {
        ...next,
        cooldownUntil: { ...next.cooldownUntil, [lease.keyIndex]: now + delay },
      };
    }
    case "unauthorized": {
      return next.quarantined.includes(lease.keyIndex)
        ? next
        : { ...next, quarantined: [...next.quarantined, lease.keyIndex] };
    }
    case "transient": {
      // Short cooldown so the next attempt in the same pass prefers
      // another key, without treating a 5xx as a long outage.
      return {
        ...next,
        cooldownUntil: { ...next.cooldownUntil, [lease.keyIndex]: now + 1000 },
      };
    }
    case "invalid_request":
      // Do not punish the key for a bad request; do not rotate either
      // (the adapter never retries 400s across keys).
      return next;
  }
}
