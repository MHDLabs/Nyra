// Persistent Telegram Outbox (D1). Records every outgoing delivery
// attempt so Worker restarts and Queue retries can resume safely.
// Ambiguous outcomes are explicit: an ambiguous record must never be
// blindly resent.
export type OutboxStatus = "pending" | "sent" | "failed" | "ambiguous" | "retry_scheduled";

export type OutboxRecord = {
  outbox_id: string;
  conversation_key: string;
  turn_id: string | null;
  job_id: string | null;
  chat_id: number;
  message_id: number | null;
  method: string;
  status: OutboxStatus;
  attempts: number;
  last_error_category: string | null;
  retry_at: number | null;
  created_at: number;
  updated_at: number;
};

export type D1Like = {
  prepare: (sql: string) => {
    bind: (...args: unknown[]) => {
      run: () => Promise<{ meta?: { changes?: number } }>;
      first: <T = unknown>() => Promise<T | null>;
      all: <T = unknown>() => Promise<{ results: T[] }>;
    };
  };
};

export async function createOutboxRecord(
  db: D1Like,
  record: Omit<OutboxRecord, "status" | "attempts" | "last_error_category" | "retry_at" | "created_at" | "updated_at"> & { status?: OutboxStatus }
): Promise<void> {
  const nowMs = Date.now();
  await db
    .prepare(
      "INSERT INTO telegram_outbox (outbox_id, conversation_key, turn_id, job_id, chat_id, message_id, method, status, attempts, last_error_category, retry_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, ?, ?)"
    )
    .bind(
      record.outbox_id,
      record.conversation_key,
      record.turn_id ?? null,
      record.job_id ?? null,
      record.chat_id,
      record.message_id ?? null,
      record.method,
      record.status ?? "pending",
      nowMs,
      nowMs
    )
    .run();
}

export async function updateOutboxRecord(
  db: D1Like,
  outboxId: string,
  patch: Partial<Pick<OutboxRecord, "status" | "attempts" | "last_error_category" | "retry_at" | "message_id">>
): Promise<void> {
  const sets: string[] = ["updated_at = ?"];
  const values: unknown[] = [Date.now()];
  if (patch.status !== undefined) { sets.push("status = ?"); values.push(patch.status); }
  if (patch.attempts !== undefined) { sets.push("attempts = ?"); values.push(patch.attempts); }
  if (patch.last_error_category !== undefined) { sets.push("last_error_category = ?"); values.push(patch.last_error_category); }
  if (patch.retry_at !== undefined) { sets.push("retry_at = ?"); values.push(patch.retry_at); }
  if (patch.message_id !== undefined) { sets.push("message_id = ?"); values.push(patch.message_id); }
  values.push(outboxId);
  await db.prepare(`UPDATE telegram_outbox SET ${sets.join(", ")} WHERE outbox_id = ?`).bind(...values).run();
}

export async function getOutboxRecord(db: D1Like, outboxId: string): Promise<OutboxRecord | null> {
  return db.prepare("SELECT * FROM telegram_outbox WHERE outbox_id = ?").bind(outboxId).first<OutboxRecord>();
}

export async function listPendingOutbox(db: D1Like, limit = 50): Promise<OutboxRecord[]> {
  const result = await db
    .prepare("SELECT * FROM telegram_outbox WHERE status IN ('pending', 'retry_scheduled') AND (retry_at IS NULL OR retry_at <= ?) ORDER BY created_at ASC LIMIT ?")
    .bind(Date.now(), limit)
    .all<OutboxRecord>();
  return result.results || [];
}
