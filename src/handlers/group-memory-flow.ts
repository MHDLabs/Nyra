// Group-memory management from a PRIVATE chat with the bot, for verified
// Telegram group administrators only. Every action re-verifies the
// caller's CURRENT admin role live via getChatMember; cached roles are
// never trusted, and sensitive operations are denied when the role
// cannot be verified (getChatMember for other users is only guaranteed
// when the bot itself is an admin of the group).
import type { NyraEnv } from "../../types/env.js";
import { escapeHtml } from "../utils.js";
import { sendMessage, editMessage, buildInlineKeyboard, tg } from "../telegram.js";
import { getFlowState, setFlowState, clearFlowState } from "../db.js";
import {
  listGroupMemory,
  addGroupMemory,
  editGroupMemory,
  deleteGroupMemoryEntry,
  clearGroupMemory,
  GroupMemoryAuthorizationError,
} from "../memory/group-memory.js";

type WorkerCtx = { waitUntil?(promise: Promise<unknown>): void };

/** Live admin check: creator/administrator only; any failure denies. */
export function liveGroupAdminChecker(env: NyraEnv) {
  return async (chatId: number, userId: number): Promise<boolean> => {
    try {
      const res = await tg(env, "getChatMember", { chat_id: chatId, user_id: userId });
      if (!res || !res.ok || !res.result) return false;
      const status = String(res.result.status || "");
      return status === "creator" || status === "administrator";
    } catch {
      return false;
    }
  };
}

const ADMIN_DENIED =
  "Could not verify that you are currently an administrator of that group. " +
  "Group memory can only be managed by verified group admins, and the bot must be an admin of the group to verify roles.";

async function eligibleGroups(env: NyraEnv, userId: number): Promise<Array<{ chat_id: number; title: string }>> {
  const result = await env.DB.prepare(
    "SELECT chat_id, title FROM chats WHERE chat_type IN ('group', 'supergroup') AND enabled = 1 ORDER BY title ASC LIMIT 25"
  ).all<{ chat_id: number; title: string }>();
  const checker = liveGroupAdminChecker(env);
  const eligible: Array<{ chat_id: number; title: string }> = [];
  for (const row of result.results || []) {
    if (await checker(Number(row.chat_id), userId)) eligible.push(row);
  }
  return eligible;
}

export async function showGroupMemoryMenu(env: NyraEnv, chatId: number, userId: number): Promise<void> {
  const groups = await eligibleGroups(env, userId);
  if (!groups.length) {
    await sendMessage(
      env,
      chatId,
      "No groups found where you are currently a verified administrator.\n\n" +
        "Group memory is managed only by live-verified group admins, and the bot must be an admin of the group to verify your role. " +
        "Add Nyra to the group as an admin, then try /groupmemory again."
    );
    return;
  }
  const rows = groups.map((g) => [
    { text: (g.title || String(g.chat_id)).slice(0, 48), callback_data: "gmem:pick:" + g.chat_id },
  ]);
  await sendMessage(env, chatId, "<b>Group memory</b>\n\nSelect a group you administer:", {
    parse_mode: "HTML",
    reply_markup: buildInlineKeyboard(rows),
  });
}

async function showGroupEntries(env: NyraEnv, chatId: number, messageId: number | null, userId: number, groupId: number, title: string): Promise<void> {
  const checker = liveGroupAdminChecker(env);
  let entries;
  try {
    entries = await listGroupMemory(env.DB, checker, groupId, userId);
  } catch (error) {
    if (error instanceof GroupMemoryAuthorizationError) {
      const text = ADMIN_DENIED;
      if (messageId) await editMessage(env, chatId, messageId, text);
      else await sendMessage(env, chatId, text);
      return;
    }
    throw error;
  }
  const lines = ["<b>Group memory</b> — " + escapeHtml(title || String(groupId)), ""];
  if (!entries.length) lines.push("No shared facts yet.");
  const rows: Array<Array<{ text: string; callback_data: string }>> = [];
  entries.forEach((entry, i) => {
    lines.push((i + 1) + ". " + escapeHtml(entry.content.slice(0, 200)));
    rows.push([
      { text: "✏️ " + (i + 1), callback_data: "gmem:edit:" + groupId + ":" + entry.entry_id },
      { text: "🗑 " + (i + 1), callback_data: "gmem:del:" + groupId + ":" + entry.entry_id },
    ]);
  });
  rows.push([{ text: "➕ Add fact", callback_data: "gmem:add:" + groupId }]);
  rows.push([{ text: "🧹 Clear all…", callback_data: "gmem:clearask:" + groupId }]);
  rows.push([{ text: "← Groups", callback_data: "gmem:back" }]);
  const text = lines.join("\n");
  if (messageId) await editMessage(env, chatId, messageId, text, buildInlineKeyboard(rows), "HTML");
  else await sendMessage(env, chatId, text, { parse_mode: "HTML", reply_markup: buildInlineKeyboard(rows) });
}

export async function handleGroupMemoryCallback(
  env: NyraEnv,
  ctx: WorkerCtx,
  query: { id: string | number; from: { id: number }; message?: { chat: { id: number }; message_id: number } | null; data: string }
): Promise<void> {
  const parts = String(query.data || "").split(":");
  const action = parts[1];
  const chatId = query.message ? query.message.chat.id : query.from.id;
  const messageId = query.message ? query.message.message_id : null;
  const userId = query.from.id;
  const groupId = parts[2] ? Number(parts[2]) : NaN;

  if (action === "back") {
    if (messageId) await editMessage(env, chatId, messageId, "Select a group:");
    await showGroupMemoryMenu(env, chatId, userId);
    return;
  }
  if (!Number.isFinite(groupId)) return;
  const checker = liveGroupAdminChecker(env);

  if (action === "pick") {
    const groups = await eligibleGroups(env, userId);
    const group = groups.find((g) => Number(g.chat_id) === groupId);
    if (!group) {
      if (messageId) await editMessage(env, chatId, messageId, ADMIN_DENIED);
      return;
    }
    await showGroupEntries(env, chatId, messageId, userId, groupId, group.title || String(groupId));
    return;
  }
  if (action === "add") {
    if (!(await checker(groupId, userId))) {
      if (messageId) await editMessage(env, chatId, messageId, ADMIN_DENIED);
      return;
    }
    await setFlowState(env, userId, { flowType: "group_memory_add", chatId: groupId });
    const text = "Send the fact to remember for this group (one message). Send /cancel to stop.";
    if (messageId) await editMessage(env, chatId, messageId, text);
    else await sendMessage(env, chatId, text);
    return;
  }
  if (action === "edit") {
    const entryId = parts[3] || "";
    if (!(await checker(groupId, userId))) {
      if (messageId) await editMessage(env, chatId, messageId, ADMIN_DENIED);
      return;
    }
    await setFlowState(env, userId, { flowType: "group_memory_edit", chatId: groupId, entryId });
    const text = "Send the replacement text for this group-memory entry. Send /cancel to stop.";
    if (messageId) await editMessage(env, chatId, messageId, text);
    else await sendMessage(env, chatId, text);
    return;
  }
  if (action === "del") {
    const entryId = parts[3] || "";
    try {
      const deleted = await deleteGroupMemoryEntry(env.DB, checker, groupId, userId, entryId);
      await showGroupEntries(env, chatId, messageId, userId, groupId, String(groupId));
      if (!deleted && messageId) await editMessage(env, chatId, messageId, "That entry no longer exists.");
    } catch (error) {
      if (error instanceof GroupMemoryAuthorizationError && messageId) {
        await editMessage(env, chatId, messageId, ADMIN_DENIED);
      } else throw error;
    }
    return;
  }
  if (action === "clearask") {
    if (!(await checker(groupId, userId))) {
      if (messageId) await editMessage(env, chatId, messageId, ADMIN_DENIED);
      return;
    }
    const rows = [
      [{ text: "✅ Yes, clear all group memory", callback_data: "gmem:clear:" + groupId }],
      [{ text: "Cancel", callback_data: "gmem:pick:" + groupId }],
    ];
    const text = "Clear ALL group memory for this group, including its derived summary? This cannot be undone.";
    if (messageId) await editMessage(env, chatId, messageId, text, buildInlineKeyboard(rows));
    else await sendMessage(env, chatId, text, { reply_markup: buildInlineKeyboard(rows) });
    return;
  }
  if (action === "clear") {
    try {
      await clearGroupMemory(env.DB, checker, groupId, userId);
      const text = "Group memory cleared. Entries and the derived summary were removed; stale consolidation jobs cannot repopulate them.";
      if (messageId) await editMessage(env, chatId, messageId, text);
      else await sendMessage(env, chatId, text);
    } catch (error) {
      if (error instanceof GroupMemoryAuthorizationError && messageId) {
        await editMessage(env, chatId, messageId, ADMIN_DENIED);
      } else throw error;
    }
    return;
  }
}

/** Capture the next private message as a group-memory add/edit. */
export async function handleGroupMemoryFlowMessage(
  env: NyraEnv,
  chatId: number,
  userId: number,
  text: string,
  flowState: Record<string, unknown>
): Promise<void> {
  const groupId = Number(flowState.chatId);
  const checker = liveGroupAdminChecker(env);
  await clearFlowState(env, userId);
  try {
    if (flowState.flowType === "group_memory_add") {
      await addGroupMemory(env.DB, checker, groupId, userId, text);
      await sendMessage(env, chatId, "✅ Saved to this group's shared memory.");
    } else {
      const ok = await editGroupMemory(env.DB, checker, groupId, userId, String(flowState.entryId || ""), text);
      await sendMessage(env, chatId, ok ? "✅ Group memory entry updated." : "That entry no longer exists.");
    }
  } catch (error) {
    if (error instanceof GroupMemoryAuthorizationError) {
      await sendMessage(env, chatId, ADMIN_DENIED);
    } else {
      await sendMessage(env, chatId, "Could not save that group memory entry. Please try again.");
    }
  }
  // Refresh the group list so the manager can continue from the menu.
  await showGroupMemoryMenu(env, chatId, userId);
}

export async function getGroupMemoryFlowState(env: NyraEnv, userId: number) {
  return getFlowState(env, userId);
}
