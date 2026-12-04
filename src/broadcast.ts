// Broadcast campaign system
import { now, isAdmin, checkRateLimit } from "./utils.js";
import { Messenger } from "./telegram/messenger.js";
import { createOutboxRecord, updateOutboxRecord } from "./telegram/outbox.js";

const BROADCAST_RATE_LIMIT_PER_SEC = 20; // Telegram limit: 30 msg/sec, use 20 for safety
const BROADCAST_BATCH_SIZE = 50;

/**
 * Create a new broadcast campaign
 */
export async function createBroadcast(env, adminId, message, targetType, targetFilter = null) {
  if (!isAdmin(env, adminId)) {
    throw new Error("Unauthorized");
  }

  const broadcastId = crypto.randomUUID();
  const createdAt = now();

  await env.DB.prepare(`
    INSERT INTO broadcasts (
      broadcast_id, created_by, message, target_type, target_filter,
      status, total_count, sent_count, failed_count,
      created_at, started_at, completed_at
    ) VALUES (?, ?, ?, ?, ?, 'draft', 0, 0, 0, ?, NULL, NULL)
  `).bind(
    broadcastId,
    adminId,
    message,
    targetType,
    targetFilter,
    createdAt
  ).run();

  return { broadcastId: broadcastId };
}

/**
 * Get broadcast details
 */
export async function getBroadcast(env, broadcastId) {
  return await env.DB.prepare(`
    SELECT * FROM broadcasts WHERE broadcast_id = ?
  `).bind(broadcastId).first();
}

/**
 * Calculate target recipients for a broadcast. The returned rows are the
 * durable audience snapshot: eligibility is evaluated here, at start
 * time, and recipients are frozen into broadcast_recipients.
 *
 * Target types: legacy "all_users" / "active_users" / "all_chats", plus
 * "selected_private" / "selected_groups" (targetFilter = JSON array or
 * array of numeric ids), "all_private", "all_groups", and "global".
 *
 * Private eligibility: registered user, not blocked, not opted out /
 * suppressed (broadcast_suppressed). Group eligibility: registered chat,
 * enabled, bot is a member with send permission is verified live at
 * send time (a stale membership row must not suppress a valid group,
 * and a removed bot must not keep receiving attempts — see the
 * send-time check in processBroadcast).
 */
export async function calculateBroadcastTargets(env, targetType, targetFilter) {
  const cutoff = now() - (30 * 24 * 60 * 60);
  const privateWhere = "telegram_id NOT IN (SELECT telegram_id FROM blocked_users) AND COALESCE(broadcast_suppressed, 0) = 0";
  const parseSelectedIds = (filter) => {
    let raw = filter;
    if (typeof raw === "string") {
      try { raw = JSON.parse(raw); } catch { throw new Error("Invalid target filter"); }
    }
    if (!Array.isArray(raw)) throw new Error("Invalid target filter");
    const ids = [...new Set(raw.map((v) => Number(v)).filter((v) => Number.isFinite(v)))];
    if (ids.length > 5000) throw new Error("Too many selected recipients");
    return ids;
  };
  const placeholders = (ids) => ids.map(() => "?").join(",");
  let rows: any[] = [];
  if (targetType === "all_users" || targetType === "all_private") {
    const result = await env.DB.prepare("SELECT telegram_id, 'private' AS kind FROM users WHERE " + privateWhere).all();
    rows = result.results || [];
  } else if (targetType === "active_users") {
    const result = await env.DB.prepare("SELECT DISTINCT telegram_id, 'private' AS kind FROM users WHERE last_seen_at > ? AND " + privateWhere).bind(cutoff).all();
    rows = result.results || [];
  } else if (targetType === "all_chats" || targetType === "all_groups") {
    const result = await env.DB.prepare("SELECT chat_id, 'group' AS kind FROM chats WHERE enabled = 1 AND (chat_type = 'group' OR chat_type = 'supergroup')").all();
    rows = result.results || [];
  } else if (targetType === "selected_private") {
    const ids = parseSelectedIds(targetFilter);
    if (ids.length) {
      const result = await env.DB.prepare("SELECT telegram_id, 'private' AS kind FROM users WHERE telegram_id IN (" + placeholders(ids) + ") AND " + privateWhere).bind(...ids).all();
      rows = result.results || [];
    }
  } else if (targetType === "selected_groups") {
    const ids = parseSelectedIds(targetFilter);
    if (ids.length) {
      const result = await env.DB.prepare("SELECT chat_id, 'group' AS kind FROM chats WHERE chat_id IN (" + placeholders(ids) + ") AND enabled = 1 AND (chat_type = 'group' OR chat_type = 'supergroup')").bind(...ids).all();
      rows = result.results || [];
    }
  } else if (targetType === "global") {
    const priv = await env.DB.prepare("SELECT telegram_id, 'private' AS kind FROM users WHERE " + privateWhere).all();
    const grp = await env.DB.prepare("SELECT chat_id, 'group' AS kind FROM chats WHERE enabled = 1 AND (chat_type = 'group' OR chat_type = 'supergroup')").all();
    rows = [...(priv.results || []), ...(grp.results || [])];
  } else {
    throw new Error("Invalid target type");
  }
  return rows;
}

/**
 * Start a broadcast campaign
 */
export async function startBroadcast(env, ctx, broadcastId, adminId) {
  if (!isAdmin(env, adminId)) {
    throw new Error("Unauthorized");
  }

  const broadcast = await getBroadcast(env, broadcastId);
  if (!broadcast) {
    throw new Error("Broadcast not found");
  }

  if (broadcast.status !== "draft") {
    throw new Error("Broadcast already started");
  }

  // Calculate targets
  const targets = await calculateBroadcastTargets(env, broadcast.target_type, broadcast.target_filter);
  const totalCount = targets.length;

  if (totalCount === 0) {
    throw new Error("No recipients found");
  }

  // Update status and insert recipients
  await env.DB.prepare(`
    UPDATE broadcasts 
    SET status = 'running', total_count = ?, started_at = ?
    WHERE broadcast_id = ?
  `).bind(totalCount, now(), broadcastId).run();

  // Insert recipients, snapshotting each recipient's kind.
  const stmt = env.DB.prepare(`
    INSERT INTO broadcast_recipients (
      broadcast_id, recipient_id, recipient_kind, status, created_at
    ) VALUES (?, ?, ?, 'pending', ?)
  `);

  // Insert recipients in chunks of 100 (D1 batch limit)
  const D1_BATCH_LIMIT = 100;
  for (let i = 0; i < targets.length; i += D1_BATCH_LIMIT) {
    const chunk = targets.slice(i, i + D1_BATCH_LIMIT);
    const batch: any[] = [];
    for (const target of chunk) {
      const recipientId = target.telegram_id || target.chat_id;
      batch.push(stmt.bind(broadcastId, recipientId, target.kind || null, now()));
    }
    await env.DB.batch(batch);
  }

  // Start async processing
  if (ctx && ctx.waitUntil) {
    ctx.waitUntil(processBroadcast(env, broadcastId));
  } else {
    // For testing or when ctx not available
    processBroadcast(env, broadcastId).catch(err => {
      console.error("Broadcast processing failed:", err.message);
    });
  }

  return { totalCount: totalCount };
}

/**
 * Process broadcast campaign (async)
 */
async function processBroadcast(env, broadcastId) {
  try {
    while (true) {
      const broadcast = await getBroadcast(env, broadcastId);
      if (!broadcast) break;
      
      if (broadcast.status === "paused" || broadcast.status === "cancelled") {
        break;
      }

      // Get next batch of pending recipients (atomic claim)
      const claimTime = now();
      const recipients = await env.DB.prepare(`
        UPDATE broadcast_recipients
        SET status = 'processing', claimed_at = ?
        WHERE recipient_id IN (
          SELECT recipient_id FROM broadcast_recipients
          WHERE broadcast_id = ? AND status = 'pending'
          LIMIT ?
        )
        RETURNING recipient_id, recipient_kind
      `).bind(claimTime, broadcastId, BROADCAST_BATCH_SIZE).all();

      if (!recipients.results || recipients.results.length === 0) {
        // All sent, mark as completed
        await env.DB.prepare(`
          UPDATE broadcasts
          SET status = 'completed', completed_at = ?
          WHERE broadcast_id = ?
        `).bind(now(), broadcastId).run();
        break;
      }

      const messenger = new Messenger({ token: String(env.TELEGRAM_BOT_TOKEN || "") });
      // Send to each recipient with rate limiting, via the shared
      // Messenger. Outcomes: sent / failed / blocked (learned from a
      // Forbidden response; private recipients are suppressed for
      // future broadcasts) / skipped (no longer eligible at send time).
      for (const recipient of recipients.results) {
        const recipientId = recipient.recipient_id;
        const recipientKind = recipient.recipient_kind || "private";
        const outboxId = crypto.randomUUID();
        try {
          // Rate limit check
          const rateOk = await checkRateLimit(env, "broadcast:send", BROADCAST_RATE_LIMIT_PER_SEC, 1);
          if (!rateOk) {
            await new Promise(resolve => setTimeout(resolve, 50));
            break;
          }
          // Send-time eligibility re-check: a user blocked or suppressed
          // since the snapshot, or a group since disabled, is skipped
          // rather than messaged.
          let stillEligible = true;
          if (recipientKind === "private") {
            const blocked = await env.DB.prepare("SELECT 1 AS x FROM blocked_users WHERE telegram_id = ?").bind(recipientId).first();
            const user = blocked ? null : await env.DB.prepare("SELECT broadcast_suppressed FROM users WHERE telegram_id = ?").bind(recipientId).first();
            stillEligible = !!user && Number(user.broadcast_suppressed || 0) === 0;
          } else {
            const chat = await env.DB.prepare("SELECT enabled FROM chats WHERE chat_id = ?").bind(recipientId).first();
            stillEligible = !!chat && Number(chat.enabled) === 1;
          }
          if (!stillEligible) {
            await env.DB.prepare(`
              UPDATE broadcast_recipients
              SET status = 'skipped', claimed_at = NULL
              WHERE broadcast_id = ? AND recipient_id = ?
            `).bind(broadcastId, recipientId).run();
            continue;
          }
          await createOutboxRecord(env.DB, {
            outbox_id: outboxId,
            conversation_key: "broadcast:" + broadcastId,
            turn_id: null,
            job_id: broadcastId,
            chat_id: recipientId,
            message_id: null,
            method: "sendMessage",
          });
          const result = await messenger.sendMessage(recipientId, broadcast.message, { parse_mode: "HTML" });
          if (result.ok) {
            await updateOutboxRecord(env.DB, outboxId, { status: "sent", attempts: 1, message_id: result.result ? result.result.message_id : null });
            await env.DB.prepare(`
              UPDATE broadcast_recipients
              SET status = 'sent', sent_at = ?, claimed_at = NULL
              WHERE broadcast_id = ? AND recipient_id = ?
            `).bind(now(), broadcastId, recipientId).run();
            await env.DB.prepare(`
              UPDATE broadcasts
              SET sent_count = sent_count + 1
              WHERE broadcast_id = ?
            `).bind(broadcastId).run();
          } else if (result.ambiguous) {
            // Never blindly resend an ambiguous delivery.
            await updateOutboxRecord(env.DB, outboxId, { status: "ambiguous", attempts: 1, last_error_category: "ambiguous" });
            await env.DB.prepare(`
              UPDATE broadcast_recipients
              SET status = 'failed', error_message = ?, sent_at = ?, claimed_at = NULL
              WHERE broadcast_id = ? AND recipient_id = ?
            `).bind("ambiguous delivery (timeout after acceptance)", now(), broadcastId, recipientId).run();
            await env.DB.prepare(`
              UPDATE broadcasts
              SET failed_count = failed_count + 1
              WHERE broadcast_id = ?
            `).bind(broadcastId).run();
          } else if (result.category === "blocked" || result.category === "not_found") {
            await updateOutboxRecord(env.DB, outboxId, { status: "failed", attempts: 1, last_error_category: result.category || "blocked" });
            await env.DB.prepare(`
              UPDATE broadcast_recipients
              SET status = 'blocked', error_message = ?, sent_at = ?, claimed_at = NULL
              WHERE broadcast_id = ? AND recipient_id = ?
            `).bind(result.description || "blocked", now(), broadcastId, recipientId).run();
            // Learn the blocked state: suppress future broadcasts to
            // this private recipient.
            if (recipientKind === "private") {
              await env.DB.prepare("UPDATE users SET broadcast_suppressed = 1 WHERE telegram_id = ?").bind(recipientId).run();
            }
            await env.DB.prepare(`
              UPDATE broadcasts
              SET failed_count = failed_count + 1
              WHERE broadcast_id = ?
            `).bind(broadcastId).run();
          } else {
            throw new Error(result.description || "Send failed");
          }
        } catch (err) {
          await env.DB.prepare(`
            UPDATE broadcast_recipients
            SET status = 'failed', error_message = ?, sent_at = ?, claimed_at = NULL
            WHERE broadcast_id = ? AND recipient_id = ?
          `).bind(err.message, now(), broadcastId, recipientId).run();

          await env.DB.prepare(`
            UPDATE broadcasts
            SET failed_count = failed_count + 1
            WHERE broadcast_id = ?
          `).bind(broadcastId).run();
        }
      }

      // Small delay between batches
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  } catch (err) {
    console.error("Broadcast processing error:", err.message);
    
    // Mark broadcast as failed
    await env.DB.prepare(`
      UPDATE broadcasts 
      SET status = 'failed', completed_at = ?
      WHERE broadcast_id = ?
    `).bind(now(), broadcastId).run();
  }
}

/**
 * Pause a broadcast campaign
 */
export async function pauseBroadcast(env, broadcastId, adminId) {
  if (!isAdmin(env, adminId)) {
    throw new Error("Unauthorized");
  }

  const broadcast = await getBroadcast(env, broadcastId);
  if (!broadcast) {
    throw new Error("Broadcast not found");
  }

  if (broadcast.status !== "running") {
    throw new Error("Broadcast is not running");
  }

  await env.DB.prepare(`
    UPDATE broadcasts 
    SET status = 'paused'
    WHERE broadcast_id = ?
  `).bind(broadcastId).run();

  return { success: true };
}

/**
 * Resume a paused broadcast campaign
 */
export async function resumeBroadcast(env, ctx, broadcastId, adminId) {
  if (!isAdmin(env, adminId)) {
    throw new Error("Unauthorized");
  }

  const broadcast = await getBroadcast(env, broadcastId);
  if (!broadcast) {
    throw new Error("Broadcast not found");
  }

  if (broadcast.status !== "paused") {
    throw new Error("Broadcast is not paused");
  }

  await env.DB.prepare(`
    UPDATE broadcasts 
    SET status = 'running'
    WHERE broadcast_id = ?
  `).bind(broadcastId).run();

  // Resume processing
  if (ctx && ctx.waitUntil) {
    ctx.waitUntil(processBroadcast(env, broadcastId));
  }

  return { success: true };
}

/**
 * Cancel a broadcast campaign
 */
export async function cancelBroadcast(env, broadcastId, adminId) {
  if (!isAdmin(env, adminId)) {
    throw new Error("Unauthorized");
  }

  const broadcast = await getBroadcast(env, broadcastId);
  if (!broadcast) {
    throw new Error("Broadcast not found");
  }

  if (broadcast.status === "completed" || broadcast.status === "cancelled") {
    throw new Error("Broadcast already finished");
  }

  await env.DB.prepare(`
    UPDATE broadcasts 
    SET status = 'cancelled', completed_at = ?
    WHERE broadcast_id = ?
  `).bind(now(), broadcastId).run();

  return { success: true };
}

/**
 * List broadcasts with pagination
 */
export async function listBroadcasts(env, page = 0, limit = 20) {
  const offset = page * limit;
  
  const broadcasts = await env.DB.prepare(`
    SELECT 
      broadcast_id, created_by, message, target_type,
      status, total_count, sent_count, failed_count,
      created_at, started_at, completed_at
    FROM broadcasts 
    ORDER BY created_at DESC 
    LIMIT ? OFFSET ?
  `).bind(limit, offset).all();

  const total = await env.DB.prepare("SELECT COUNT(*) as count FROM broadcasts").first();

  return {
    broadcasts: broadcasts.results || [],
    total: total?.count || 0,
    page: page,
    hasMore: (offset + limit) < (total?.count || 0)
  };
}

/**
 * Get broadcast statistics
 */
export async function getBroadcastStats(env, broadcastId) {
  const broadcast = await getBroadcast(env, broadcastId);
  if (!broadcast) {
    throw new Error("Broadcast not found");
  }

  const statusCounts = await env.DB.prepare(`
    SELECT status, COUNT(*) as count 
    FROM broadcast_recipients 
    WHERE broadcast_id = ?
    GROUP BY status
  `).bind(broadcastId).all();

  const stats = {
    total: broadcast.total_count,
    sent: broadcast.sent_count,
    failed: broadcast.failed_count,
    pending: 0
  };

  for (const row of (statusCounts.results || [])) {
    if (row.status === "pending") stats.pending = row.count;
  }

  return stats;
}
