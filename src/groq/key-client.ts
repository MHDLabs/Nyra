// Client for the GroqKeyManagerDO. The DO returns key *indexes* only;
// the Worker resolves an index to key material from GROQ_API_KEYS held
// in Worker memory. Keys never enter DO storage and are never logged.
import { fingerprintKeySet } from "./config.js";
import type { KeyLeaseHandle, KeyLeaseProvider } from "./adapter.js";
import type { KeyOutcome } from "./key-manager-core.js";

export type DurableObjectStubLike = {
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
};

export type DurableObjectNamespaceLike = {
  get: (id: DurableObjectIdLike) => DurableObjectStubLike;
  idFromName: (name: string) => DurableObjectIdLike;
};

export type DurableObjectIdLike = unknown;

export class GroqKeyClient implements KeyLeaseProvider {
  private namespace: DurableObjectNamespaceLike;
  private keys: readonly string[];
  private fingerprintPromise: Promise<string> | null = null;

  constructor(namespace: DurableObjectNamespaceLike, keys: readonly string[]) {
    this.namespace = namespace;
    this.keys = keys;
  }

  private stub(): DurableObjectStubLike {
    return this.namespace.get(this.namespace.idFromName("groq-key-manager"));
  }

  private async fingerprint(): Promise<string> {
    if (!this.fingerprintPromise) this.fingerprintPromise = fingerprintKeySet(this.keys);
    return this.fingerprintPromise;
  }

  private async call(path: string, body: unknown): Promise<Record<string, unknown>> {
    const response = await this.stub().fetch("https://groq-key-manager" + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return (await response.json()) as Record<string, unknown>;
  }

  async configure(): Promise<void> {
    await this.call("/configure", {
      fingerprint: await this.fingerprint(),
      count: this.keys.length,
    });
  }

  async acquire(attempted: readonly number[]): Promise<KeyLeaseHandle | null> {
    await this.configure();
    const result = await this.call("/acquire", { attempted: [...attempted] });
    if (!result.ok || typeof result.leaseId !== "string" || typeof result.keyIndex !== "number") {
      return null;
    }
    return { leaseId: result.leaseId, keyIndex: result.keyIndex };
  }

  async report(lease: KeyLeaseHandle, outcome: KeyOutcome): Promise<void> {
    await this.call("/report", { leaseId: lease.leaseId, outcome });
  }

  async earliestRetryAt(): Promise<number | null> {
    const result = await this.call("/earliest-retry", {});
    return typeof result.earliestRetryAt === "number" ? result.earliestRetryAt : null;
  }
}

/** In-process lease provider for tests and for environments without DOs. */
export function createLocalKeyLeaseProvider(
  acquireFn: KeyLeaseProvider["acquire"],
  reportFn: KeyLeaseProvider["report"],
  earliestFn: KeyLeaseProvider["earliestRetryAt"]
): KeyLeaseProvider {
  return { acquire: acquireFn, report: reportFn, earliestRetryAt: earliestFn };
}
