// Build Groq adapter dependencies from the Worker env. In production
// the key leases come from the globally named GroqKeyManagerDO; when no
// DO namespace is bound (tests, local runs) a local in-process lease
// provider backed by the same state machine is used. Keys are parsed
// from GROQ_API_KEYS in Worker memory only.
import { parseGroqApiKeys } from "./config.js";
import type { GroqAdapterDeps, KeyLeaseProvider } from "./adapter.js";
import { GroqKeyClient } from "./key-client.js";
import {
  acquireKey,
  configureKeyManager,
  earliestRetryAt,
  emptyKeyManagerState,
  reportKeyResult,
  type KeyManagerState,
} from "./key-manager-core.js";
import { fingerprintKeySet } from "./config.js";

const localStates = new WeakMap<object, KeyManagerState>();
const localFingerprints = new WeakMap<object, Promise<string>>();

function localLeaseProvider(env: object, keys: readonly string[]): KeyLeaseProvider {
  return {
    acquire: async (attempted) => {
      const fingerprint = await (localFingerprints.get(env) ??
        (() => {
          const p = fingerprintKeySet(keys);
          localFingerprints.set(env, p);
          return p;
        })());
      let state = localStates.get(env) ?? emptyKeyManagerState();
      state = configureKeyManager(state, fingerprint, keys.length, Date.now());
      const result = acquireKey(state, Date.now(), attempted);
      localStates.set(env, result.state);
      return result.lease ? { leaseId: result.lease.leaseId, keyIndex: result.lease.keyIndex } : null;
    },
    report: async (lease, outcome) => {
      const state = localStates.get(env);
      if (!state) return;
      localStates.set(env, reportKeyResult(state, lease.leaseId, outcome, Date.now()));
    },
    earliestRetryAt: async () => {
      const state = localStates.get(env);
      return state ? earliestRetryAt(state, Date.now()) : null;
    },
  };
}

export function createGroqDeps(env: Record<string, unknown>): GroqAdapterDeps {
  const keys = parseGroqApiKeys(env.GROQ_API_KEYS);
  const namespace = env.GROQ_KEY_MANAGER as
    | { get: (id: unknown) => { fetch: (input: string, init?: RequestInit) => Promise<Response> }; idFromName: (name: string) => unknown }
    | undefined;
  const keyLeases: KeyLeaseProvider =
    namespace && typeof namespace.get === "function" && typeof namespace.idFromName === "function"
      ? new GroqKeyClient(namespace as never, keys)
      : localLeaseProvider(env as object, keys);
  return { keys, keyLeases };
}

/** Groq deps without throwing when keys are absent (status/reporting paths). */
export function tryCreateGroqDeps(env: Record<string, unknown>): GroqAdapterDeps | null {
  try {
    return createGroqDeps(env);
  } catch {
    return null;
  }
}
