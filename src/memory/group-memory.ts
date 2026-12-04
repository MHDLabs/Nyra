// Group memory: one isolated namespace per Telegram group. Personal
// memory (users.memory_data) is never read or written here, and group
// memory is never merged into it. Every mutation re-verifies the
// caller's current Telegram admin role via a caller-supplied checker;
// cached roles are never trusted. Full clear bumps the generation so
// stale queued consolidation jobs cannot repopulate cleared memory,
// and records an audit event WITHOUT the deleted content.
import { now } from "../utils.js";

export type GroupMemoryEntry = {
  entry_id: string;
  chat_id: number;
  content: string;
  author_id: number;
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

export type AdminChecker = (chatId: number, userId: number) => Promise<boolean>;

export class GroupMemoryAuthorizationError extends Error {
  constructor(message = "Group administrator status could not be verified") {
    super(message);
    this.name = "GroupMemoryAuthorizationError";
  }
}

async function requireGroupAdmin(
  checker: AdminChecker,
  chatId: number,
  userId: number
): Promise<void> {
  let verified = false;
  try {
    verified = await checker(chatId, userId);
  } catch {
    verified = false;
  }
  if (!verified) throw new GroupMemoryAuthorizationError();
}

export function newEntryId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function listGroupMemory(
  db: D1Like,
  checker: AdminChecker,
  chatId: number,
  userId: number
): Promise<GroupMemoryEntry[]> {
  await requireGroupAdmin(checker, chatId, userId);
  const result = await db
    .prepare("SELECT entry_id, chat_id, content, author_id, created_at, updated_at FROM group_memories WHERE chat_id = ? ORDER BY created_at ASC")
    .bind(chatId)
    .all<GroupMemoryEntry>();
  return result.results || [];
}

export async function addGroupMemory(
  db: D1Like,
  checker: AdminChecker,
  chatId: number,
  userId: number,
  content: string
): Promise<GroupMemoryEntry> {
  await requireGroupAdmin(checker, chatId, userId);
  const clean = String(content || "").trim().slice(0, 2000);
  if (!clean) throw new Error("Group memory content is empty");
  const entry: GroupMemoryEntry = {
    entry_id: newEntryId(),
    chat_id: chatId,
    content: clean,
    author_id: userId,
    created_at: now(),
    updated_at: now(),
  };
  await db
    .prepare("INSERT INTO group_memories (entry_id, chat_id, content, author_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(entry.entry_id, entry.chat_id, entry.content, entry.author_id, entry.created_at, entry.updated_at)
    .run();
  await auditGroupMemory(db, chatId, userId, "add");
  return entry;
}

export async function editGroupMemory(
  db: D1Like,
  checker: AdminChecker,
  chatId: number,
  userId: number,
  entryId: string,
  content: string
): Promise<boolean> {
  await requireGroupAdmin(checker, chatId, userId);
  const clean = String(content || "").trim().slice(0, 2000);
  if (!clean) throw new Error("Group memory content is empty");
  const result = await db
    .prepare("UPDATE group_memories SET content = ?, updated_at = ? WHERE entry_id = ? AND chat_id = ?")
    .bind(clean, now(), entryId, chatId)
    .run();
  if (!result?.meta || result.meta.changes !== 1) return false;
  await auditGroupMemory(db, chatId, userId, "edit");
  return true;
}

export async function deleteGroupMemoryEntry(
  db: D1Like,
  checker: AdminChecker,
  chatId: number,
  userId: number,
  entryId: string
): Promise<boolean> {
  await requireGroupAdmin(checker, chatId, userId);
  const result = await db
    .prepare("DELETE FROM group_memories WHERE entry_id = ? AND chat_id = ?")
    .bind(entryId, chatId)
    .run();
  if (!result?.meta || result.meta.changes !== 1) return false;
  await auditGroupMemory(db, chatId, userId, "delete");
  return true;
}

/**
 * Full clear: deletes entries AND the derived group summary, bumps the
 * memory generation (stale queued jobs check the generation before
 * writing), and audits the action without retaining deleted content.
 * Pending consolidation jobs are invalidated by the generation check
 * in the summary writer, not by deleting queue rows here.
 */
export async function clearGroupMemory(
  db: D1Like,
  checker: AdminChecker,
  chatId: number,
  userId: number
): Promise<void> {
  await requireGroupAdmin(checker, chatId, userId);
  await db.prepare("DELETE FROM group_memories WHERE chat_id = ?").bind(chatId).run();
  await db
    .prepare("UPDATE chats SET summary = '', memory_generation = COALESCE(memory_generation, 0) + 1, updated_at = ? WHERE chat_id = ?")
    .bind(now(), chatId)
    .run();
  await auditGroupMemory(db, chatId, userId, "clear_all");
}

export async function auditGroupMemory(
  db: D1Like,
  chatId: number,
  actorId: number,
  action: string
): Promise<void> {
  await db
    .prepare("INSERT INTO group_memory_audit (chat_id, actor_id, action, created_at) VALUES (?, ?, ?, ?)")
    .bind(chatId, actorId, action, now())
    .run();
}

export async function getMemoryGeneration(db: D1Like, chatId: number): Promise<number> {
  const row = await db.prepare("SELECT memory_generation FROM chats WHERE chat_id = ?").bind(chatId).first<{ memory_generation?: number }>();
  return Number(row?.memory_generation || 0);
}
