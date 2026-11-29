// @ts-nocheck — existing panel API contracts are progressively typed.
// Standalone web admin panel HTTP API — password-gated.
import { now } from "../utils.js";
import { sendMessageReturn } from "../telegram.js";
import { tg } from "../telegram.js";
import {
  isPanelConfigured, verifyPassword, createSession, destroySession,
  requireAdminSession, sessionCookieHeader, clearSessionCookieHeader,
  readSessionCookie, json
} from "./auth.js";
import {
  listPrivateChatUsers, listGroupChats, listChatMessages, logChatMessage
} from "../db/chat-logs.js";
import { blockUser, unblockUser } from "../db/users.js";
import { isAdmin } from "../utils.js";
import { ensureSchema } from "../db/schema.js";
import { getAdminModelList, createCustomModel, updateModelAdmin, setModelApiKey, setDefaultModel, deleteCustomModel } from "../providers/registry.js";
import { isMaintenanceMode, setMaintenanceMode } from "../db/maintenance.js";
import { createBroadcast, calculateBroadcastTargets, startBroadcast, pauseBroadcast, resumeBroadcast, cancelBroadcast, listBroadcasts } from "../broadcast.js";
import { listFailedUpdates, replayFailedUpdate } from "../dlq.js";

function panelHtmlResponse(html) {
  return new Response(html, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-frame-options": "DENY",
      "referrer-policy": "no-referrer"
    }
  });
}

async function serveAsset(env, path) {
  if (env.ASSETS && typeof env.ASSETS.fetch === "function") {
    try {
      const res = await env.ASSETS.fetch(new Request("https://panel.local" + path));
      if (res && res.status !== 404) {
        const headers = new Headers(res.headers);
        headers.set("cache-control", "no-store");
        return new Response(res.body, { status: res.status, headers: headers });
      }
    } catch (e) {}
  }
  return null;
}

export async function routeAdminPanel(env, ctx, request, pathname) {
  const url = new URL(request.url);
  const path = pathname || url.pathname;

  // Static shell
  if (request.method === "GET" && (path === "/admin-panel" || path === "/admin-panel/" || path === "/admin-panel/index.html")) {
    const asset = await serveAsset(env, "/admin-panel/index.html");
    if (asset) return asset;
    return panelHtmlResponse("<!doctype html><title>Admin</title><p>admin-panel assets missing</p>");
  }
  if (request.method === "GET" && (path === "/admin-panel/app.js" || path === "/admin-panel/styles.css")) {
    const asset = await serveAsset(env, path);
    if (asset) return asset;
    return new Response("Not found", { status: 404 });
  }

  if (!path.startsWith("/admin-api/")) {
    return new Response("Not Found", { status: 404 });
  }

  // Same-origin mutation guard and a hard JSON body bound for every write endpoint.
  if (["POST", "PATCH", "PUT", "DELETE"].includes(request.method)) {
    const origin = request.headers.get("Origin");
    const fetchSite = request.headers.get("Sec-Fetch-Site");
    if ((origin && origin !== url.origin) || fetchSite === "cross-site") return json(403, { error: "cross_origin_request" });
    const declared = Number(request.headers.get("Content-Length") || 0);
    if (declared > 16384) return json(413, { error: "request_too_large" });
    if (request.body) {
      const reader = request.clone().body?.getReader();
      if (reader) {
        let size = 0;
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) break;
          size += chunk.value.byteLength;
          if (size > 16384) { try { await reader.cancel(); } catch {} return json(413, { error: "request_too_large" }); }
        }
      }
    }
  }

  // Auth endpoints
  if (path === "/admin-api/login" && request.method === "POST") {
    if (!isPanelConfigured(env)) return json(503, { error: "ADMIN_PANEL_PASSWORD is not configured" });
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    try {
      await ensureSchema(env);
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ip));
      const ipHash = Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
      const nowMs = Date.now();
      const rate = await env.DB.prepare(
        "INSERT INTO admin_login_limits (ip_hash, window_started_at, attempts) VALUES (?, ?, 1) " +
        "ON CONFLICT(ip_hash) DO UPDATE SET attempts=CASE WHEN admin_login_limits.window_started_at<=? THEN 1 ELSE admin_login_limits.attempts+1 END, " +
        "window_started_at=CASE WHEN admin_login_limits.window_started_at<=? THEN excluded.window_started_at ELSE admin_login_limits.window_started_at END RETURNING attempts"
      ).bind(ipHash, nowMs, nowMs - 60000, nowMs - 60000).first();
      if (!rate || Number(rate.attempts) > 5) return json(429, { error: "rate_limited" });
    } catch (error) {
      console.error("admin login rate limit unavailable:", error instanceof Error ? error.message : String(error));
      return json(503, { error: "login_protection_unavailable" });
    }
    let body;
    try { body = await request.json(); } catch (e) { return json(400, { error: "invalid_json" }); }
    if (!verifyPassword(env, body && body.password)) return json(401, { error: "invalid_password" });
    try {
      const token = await createSession(env);
      const secure = url.protocol === "https:";
      return json(200, { ok: true }, { "set-cookie": sessionCookieHeader(token, null, secure) });
    } catch (e) {
      return json(503, { error: "session_store_unavailable" });
    }
  }

  if (path === "/admin-api/logout" && request.method === "POST") {
    const token = readSessionCookie(request);
    await destroySession(env, token);
    const secure = url.protocol === "https:";
    return json(200, { ok: true }, { "set-cookie": clearSessionCookieHeader(secure) });
  }

  if (path === "/admin-api/status" && request.method === "GET") {
    return json(200, { configured: isPanelConfigured(env) });
  }

  const auth = await requireAdminSession(env, request);
  if (!auth.ok) return auth.response;

  // GET /admin-api/me
  if (path === "/admin-api/me" && request.method === "GET") {
    return json(200, { ok: true, role: "admin" });
  }


  // Central AI model catalog. API keys are write-only; responses contain metadata only.
  if (path === "/admin-api/models" && request.method === "GET") {
    try {
      await ensureSchema(env);
      return json(200, { models: await getAdminModelList(env) });
    } catch (error) {
      console.error("admin model list failed:", error instanceof Error ? error.message : String(error));
      return json(500, { error: "models_unavailable" });
    }
  }

  if (path === "/admin-api/models" && request.method === "POST") {
    let body: any;
    try { body = await request.json(); } catch { return json(400, { error: "invalid_json" }); }
    try {
      await ensureSchema(env);
      const id = await createCustomModel(env, {
        label: body.label, model: body.model, base_url: body.base_url,
        user_selectable: body.user_selectable !== false,
        supports_vision: body.supports_vision === true,
        api_key: body.api_key
      });
      const models = await getAdminModelList(env);
      return json(201, { ok: true, id, model: models.find((item) => item.id === id) || null });
    } catch (error) {
      return json(400, { error: error instanceof Error ? error.message : "model_create_failed" });
    }
  }

  const modelMatch = path.match(/^\/admin-api\/models\/([A-Za-z0-9_-]{1,64})$/);
  if (modelMatch && request.method === "PATCH") {
    let body: any;
    try { body = await request.json(); } catch { return json(400, { error: "invalid_json" }); }
    try {
      await ensureSchema(env);
      const patch: any = {};
      for (const field of ["label", "model", "base_url", "enabled", "user_selectable", "supports_vision"]) {
        if (body[field] !== undefined) patch[field] = body[field];
      }
      if (Object.keys(patch).length) await updateModelAdmin(env, modelMatch[1], patch);
      if (typeof body.api_key === "string" && body.api_key.trim()) await setModelApiKey(env, modelMatch[1], body.api_key);
      if (body.is_default === true) {
        const current = (await getAdminModelList(env)).find((item) => item.id === modelMatch[1]);
        if (current && !current.is_default) await setDefaultModel(env, modelMatch[1]);
      }
      const models = await getAdminModelList(env);
      return json(200, { ok: true, model: models.find((item) => item.id === modelMatch[1]) || null });
    } catch (error) {
      return json(400, { error: error instanceof Error ? error.message : "model_update_failed" });
    }
  }

  if (modelMatch && request.method === "DELETE") {
    try {
      await ensureSchema(env);
      await deleteCustomModel(env, modelMatch[1]);
      return json(200, { ok: true });
    } catch (error) {
      return json(400, { error: error instanceof Error ? error.message : "model_delete_failed" });
    }
  }

  if (path === "/admin-api/maintenance" && request.method === "GET") {
    try {
      await ensureSchema(env);
      return json(200, { enabled: await isMaintenanceMode(env) });
    } catch { return json(500, { error: "maintenance_status_unavailable" }); }
  }

  if (path === "/admin-api/maintenance" && request.method === "PATCH") {
    let body: any;
    try { body = await request.json(); } catch { return json(400, { error: "invalid_json" }); }
    if (typeof body.enabled !== "boolean") return json(400, { error: "enabled_must_be_boolean" });
    try {
      await ensureSchema(env);
      await setMaintenanceMode(env, body.enabled, 0);
      return json(200, { ok: true, enabled: await isMaintenanceMode(env) });
    } catch (error) {
      return json(500, { error: error instanceof Error ? error.message : "maintenance_update_failed" });
    }
  }

  // Durable inbox: listing never marks messages read; explicit open advances only to fetched inbound rows.
  if (path === "/admin-api/inbox" && request.method === "GET") {
    try { await ensureSchema(env); const q=String(url.searchParams.get("q")||"").trim().slice(0,100); const limit=Math.min(Math.max(Number(url.searchParams.get("limit"))||60,1),100); const like="%"+q.replace(/[%_]/g,"")+"%";
      const rows=await env.DB.prepare("SELECT cl.chat_id,MAX(cl.chat_type) AS chat_type,MAX(cl.id) AS latest_log_id,MAX(cl.created_at) AS last_message_at,SUM(CASE WHEN cl.role='user' AND cl.id>COALESCE(rc.last_read_log_id,0) THEN 1 ELSE 0 END) AS unread_count,(SELECT latest.content FROM chat_logs latest WHERE latest.chat_id=cl.chat_id AND latest.role='user' ORDER BY latest.id DESC LIMIT 1) AS last_user_message FROM chat_logs cl LEFT JOIN inbox_read_cursors rc ON rc.chat_id=cl.chat_id WHERE (?='' OR CAST(cl.chat_id AS TEXT) LIKE ? OR EXISTS(SELECT 1 FROM chat_logs matched WHERE matched.chat_id=cl.chat_id AND matched.content LIKE ?)) GROUP BY cl.chat_id ORDER BY last_message_at DESC LIMIT ?").bind(q,like,like,limit).all();
      return json(200,{conversations:rows.results||[]});
    } catch(error){console.error("admin inbox list failed:",error instanceof Error?error.message:String(error));return json(500,{error:"inbox_unavailable"});}
  }
  const inboxPathPrefix="/admin-api/inbox/", inboxPathSuffix="/messages";
  const inboxChatId=path.startsWith(inboxPathPrefix)&&path.endsWith(inboxPathSuffix)?path.slice(inboxPathPrefix.length,-inboxPathSuffix.length):"";
  const inboxChat=/^-?[0-9]+$/.test(inboxChatId)?[null,inboxChatId]:null;
  if(inboxChat&&request.method==="GET"){
    try{await ensureSchema(env);const chatId=Number(inboxChat[1]);const limit=Math.min(Math.max(Number(url.searchParams.get("limit"))||60,1),100);const beforeId=Number(url.searchParams.get("before_id"));const hasBefore=Number.isSafeInteger(beforeId)&&beforeId>0;
      const result=await env.DB.prepare("SELECT id,chat_id,chat_type,message_id,user_id,role,content,media_type,created_at FROM chat_logs WHERE chat_id=? "+(hasBefore?"AND id < ? ":"")+"ORDER BY id DESC LIMIT ?").bind(...(hasBefore?[chatId,beforeId,limit]:[chatId,limit])).all();const messages=(result.results||[]).reverse();
      if(url.searchParams.get("open")==="1"){const lastInbound=messages.reduce((max,item)=>item.role==="user"?Math.max(max,Number(item.id)||0):max,0);if(lastInbound>0)await env.DB.prepare("INSERT INTO inbox_read_cursors(chat_id,last_read_log_id,updated_at) VALUES(?,?,?) ON CONFLICT(chat_id) DO UPDATE SET last_read_log_id=MAX(inbox_read_cursors.last_read_log_id,excluded.last_read_log_id),updated_at=excluded.updated_at").bind(chatId,lastInbound,now()).run();}
      return json(200,{chat_id:chatId,messages,next_before_id:messages.length?messages[0].id:null});
    }catch(error){console.error("admin inbox conversation failed:",error instanceof Error?error.message:String(error));return json(500,{error:"conversation_unavailable"});}
  }

  // Durable broadcast campaigns: create a draft, preview recipient count, then explicitly start.
  if(path==="/admin-api/broadcasts"&&request.method==="GET"){try{await ensureSchema(env);const page=Math.min(Math.max(Number(url.searchParams.get("page"))||0,0),1000);return json(200,await listBroadcasts(env,page,20));}catch{return json(500,{error:"broadcasts_unavailable"});}}
  if(path==="/admin-api/broadcasts"&&request.method==="POST"){let body;try{body=await request.json();}catch{return json(400,{error:"invalid_json"});}const message=String(body.message||"").trim(),targetType=String(body.target_type||"");if(!message||message.length>4000)return json(400,{error:"invalid_message"});if(!["all_users","active_users","all_chats"].includes(targetType))return json(400,{error:"invalid_target"});try{await ensureSchema(env);const adminId=Number(String(env.ADMIN_IDS||"").split(",")[0].trim());const created=await createBroadcast(env,adminId,message,targetType,null);const targets=await calculateBroadcastTargets(env,targetType,null);return json(201,{ok:true,broadcast_id:created.broadcastId,preview_count:targets.length});}catch(error){return json(400,{error:error instanceof Error?error.message:"broadcast_create_failed"});}}
  const broadcastPrefix="/admin-api/broadcasts/";
  const broadcastId=path.startsWith(broadcastPrefix)?path.slice(broadcastPrefix.length):"";
  const broadcastMatch=/^[A-Za-z0-9_-]{1,64}$/.test(broadcastId)?[null,broadcastId]:null;
  if(broadcastMatch&&request.method==="POST"){try{await ensureSchema(env);const adminId=Number(String(env.ADMIN_IDS||"").split(",")[0].trim());const result=await startBroadcast(env,ctx,broadcastMatch[1],adminId);return json(202,{ok:true,total_count:result.totalCount});}catch(error){return json(400,{error:error instanceof Error?error.message:"broadcast_start_failed"});}}
  if(broadcastMatch&&request.method==="PATCH"){let body;try{body=await request.json();}catch{return json(400,{error:"invalid_json"});}try{const adminId=Number(String(env.ADMIN_IDS||"").split(",")[0].trim());let result;if(body.action==="pause")result=await pauseBroadcast(env,broadcastMatch[1],adminId);else if(body.action==="resume")result=await resumeBroadcast(env,ctx,broadcastMatch[1],adminId);else if(body.action==="cancel")result=await cancelBroadcast(env,broadcastMatch[1],adminId);else return json(400,{error:"invalid_action"});return json(200,{ok:true,...result});}catch(error){return json(400,{error:error instanceof Error?error.message:"broadcast_update_failed"});}}

  // GET /admin-api/users
  if (path === "/admin-api/users" && request.method === "GET") {
    const rows = await listPrivateChatUsers(env, {
      q: url.searchParams.get("q") || "",
      limit: url.searchParams.get("limit"),
      offset: url.searchParams.get("offset")
    });
    return json(200, { users: rows });
  }

  // GET /admin-api/users/:id
  const userMatch = path.match(/^\/admin-api\/users\/(-?\d+)$/);
  if (userMatch && request.method === "GET") {
    const id = Number(userMatch[1]);
    const row = await env.DB.prepare(
      "SELECT telegram_id, first_name, last_name, username, preferred_name, language_code, locale, personality_id, " +
      "memory_mode, memory_data, custom_instructions, usage_stats, msg_counter, onboarding_completed, " +
      "created_at, last_seen_at, updated_at FROM users WHERE telegram_id = ?"
    ).bind(id).first();
    if (!row) return json(404, { error: "not_found" });
    let blocked = false;
    try {
      const b = await env.DB.prepare("SELECT 1 AS x FROM blocked_users WHERE telegram_id = ?").bind(id).first();
      blocked = !!(b && b.x);
    } catch (e) {}
    // Never expose encrypted API keys
    return json(200, {
      user: row,
      blocked: blocked,
      memory: safeParse(row.memory_data),
      usage: safeParse(row.usage_stats)
    });
  }

  // PATCH /admin-api/users/:id
  if (userMatch && request.method === "PATCH") {
    const id = Number(userMatch[1]);
    let body;
    try { body = await request.json(); } catch (e) { return json(400, { error: "invalid_json" }); }
    const sets: any[] = [];
    const binds: any[] = [];
    function setCol(col, val) { sets.push(col + " = ?"); binds.push(val); }
    if (body.preferred_name !== undefined) setCol("preferred_name", String(body.preferred_name || "").slice(0, 64));
    if (body.locale !== undefined) setCol("locale", String(body.locale || "").slice(0, 16));
    if (body.personality_id !== undefined) setCol("personality_id", String(body.personality_id || "default").slice(0, 64));
    if (body.memory_mode !== undefined) setCol("memory_mode", String(body.memory_mode || "normal").slice(0, 16));
    if (body.custom_instructions !== undefined) setCol("custom_instructions", body.custom_instructions ? String(body.custom_instructions).slice(0, 2000) : null);
    try {
      if (sets.length) {
        sets.push("updated_at = ?");
        binds.push(now());
        binds.push(id);
        await env.DB.prepare("UPDATE users SET " + sets.join(", ") + " WHERE telegram_id = ?").bind(...binds).run();
      }
      if (body.blocked === true) {
        if (isAdmin(env, id)) return json(400, { error: "cannot_block_admin" });
        await blockUser(env, id, 0, "admin panel");
      } else if (body.blocked === false) {
        await unblockUser(env, id);
      }
    } catch (e) {
      console.error("admin PATCH user failed:", e.message);
      return json(500, { error: "update_failed" });
    }
    return json(200, { ok: true });
  }

  // GET /admin-api/users/:id/messages  (private chat archive)
  const userMsgs = path.match(/^\/admin-api\/users\/(-?\d+)\/messages$/);
  if (userMsgs && request.method === "GET") {
    const id = Number(userMsgs[1]);
    const messages = await listChatMessages(env, id, {
      limit: url.searchParams.get("limit"),
      before_id: url.searchParams.get("before_id")
    });
    return json(200, { chat_id: id, chat_type: "private", messages: messages });
  }

  // GET /admin-api/users/:id/avatar
  const avatarMatch = path.match(/^\/admin-api\/users\/(-?\d+)\/avatar$/);
  if (avatarMatch && request.method === "GET") {
    const id = Number(avatarMatch[1]);
    try {
      const photos = await tg(env, "getUserProfilePhotos", { user_id: id, limit: 1 });
      if (!photos || !photos.ok || !photos.result || !photos.result.total_count) {
        return new Response(null, { status: 404 });
      }
      const sizes = photos.result.photos[0];
      const best = sizes[sizes.length - 1];
      const file = await tg(env, "getFile", { file_id: best.file_id });
      if (!file || !file.ok || !file.result || !file.result.file_path) {
        return new Response(null, { status: 404 });
      }
      const filePath = file.result.file_path;
      const tgUrl = "https://api.telegram.org/file/bot" + env.TELEGRAM_BOT_TOKEN + "/" + filePath;
      const img = await fetch(tgUrl);
      if (!img.ok) return new Response(null, { status: 404 });
      return new Response(img.body, {
        status: 200,
        headers: {
          "content-type": img.headers.get("content-type") || "image/jpeg",
          "cache-control": "private, max-age=300"
        }
      });
    } catch (e) {
      return new Response(null, { status: 404 });
    }
  }

  const groupPathPrefix="/admin-api/groups/";
  const groupIdText=path.startsWith(groupPathPrefix)?path.slice(groupPathPrefix.length):"";
  if(request.method==="PATCH"&&/^-?[0-9]+$/.test(groupIdText)){
    let body;try{body=await request.json();}catch{return json(400,{error:"invalid_json"});}
    if(typeof body.enabled!=="boolean")return json(400,{error:"enabled_must_be_boolean"});
    try{const result=await env.DB.prepare("UPDATE chats SET enabled=?,mode=?,disabled_by_admin=?,updated_at=? WHERE chat_id=? AND chat_type IN ('group','supergroup')").bind(body.enabled?1:0,body.enabled?"enabled":"disabled",body.enabled?0:1,now(),Number(groupIdText)).run();if(!result?.meta||result.meta.changes===0)return json(404,{error:"group_not_found"});return json(200,{ok:true,enabled:body.enabled});}catch(error){return json(500,{error:"group_update_failed"});}
  }
  // GET /admin-api/groups
  if (path === "/admin-api/groups" && request.method === "GET") {
    const groups = await listGroupChats(env, {
      limit: url.searchParams.get("limit"),
      offset: url.searchParams.get("offset")
    });
    return json(200, { groups: groups });
  }

  // GET /admin-api/chats/:id/messages
  const chatMsgs = path.match(/^\/admin-api\/chats\/(-?\d+)\/messages$/);
  if (chatMsgs && request.method === "GET") {
    const chatId = Number(chatMsgs[1]);
    const messages = await listChatMessages(env, chatId, {
      limit: url.searchParams.get("limit"),
      before_id: url.searchParams.get("before_id")
    });
    return json(200, { chat_id: chatId, messages: messages });
  }

  // POST /admin-api/send
  if (path === "/admin-api/send" && request.method === "POST") {
    let body;
    try { body = await request.json(); } catch (e) { return json(400, { error: "invalid_json" }); }
    const text = String(body && body.text ? body.text : "").trim();
    if (!text || text.length > 4000) return json(400, { error: "invalid_text" });

    try {
      if (body.all === true) return json(400, { error: "use_broadcast_campaign" });

      const target = body.telegram_id != null ? Number(body.telegram_id)
        : body.chat_id != null ? Number(body.chat_id) : NaN;
      if (!Number.isFinite(target)) return json(400, { error: "missing_target" });
      const r = await sendMessageReturn(env, target, text, { parse_mode: body.parse_mode || undefined });
      if (!r || !r.ok) return json(502, { error: "send_failed", detail: r && r.description });
      const chatType = body.chat_type === "group" || body.chat_type === "supergroup" ? body.chat_type : "private";
      await logChatMessage(env, {
        chat_id: target, chat_type: chatType, message_id: r.result && r.result.message_id,
        user_id: null, role: "assistant", content: text, created_at: now()
      });
      return json(200, { ok: true, message_id: r.result && r.result.message_id });
    } catch (e) {
      console.error("admin send failed:", e.message);
      return json(500, { error: "send_failed" });
    }
  }

  if(path==="/admin-api/failed-updates"&&request.method==="GET"){try{const data=await listFailedUpdates(env,Math.min(Number(url.searchParams.get("limit"))||30,100),0);return json(200,data);}catch(error){return json(500,{error:"failed_updates_unavailable"});}}
  const failedPrefix="/admin-api/failed-updates/",failedSuffix="/replay";
  const failedId=path.startsWith(failedPrefix)&&path.endsWith(failedSuffix)?path.slice(failedPrefix.length,-failedSuffix.length):"";
  if(request.method==="POST"&&/^[0-9]+$/.test(failedId)){const ok=await replayFailedUpdate(env,Number(failedId));return ok?json(202,{ok:true}):json(400,{error:"replay_failed"});}

  // GET /admin-api/stats
  if (path === "/admin-api/stats" && request.method === "GET") {
    try {
      await ensureSchema(env);
      const users = await env.DB.prepare("SELECT COUNT(*) AS c FROM users").first();
      const logs = await env.DB.prepare("SELECT COUNT(*) AS c FROM chat_logs").first();
      const models = await getAdminModelList(env);
      const defaultModel = models.find((item) => item.enabled && item.is_default && item.has_api_key);
      const conversations = await env.DB.prepare("SELECT COUNT(DISTINCT chat_id) AS c FROM chat_logs").first();
      const unread = await env.DB.prepare("SELECT COUNT(*) AS c FROM chat_logs cl LEFT JOIN inbox_read_cursors rc ON rc.chat_id=cl.chat_id WHERE cl.role='user' AND cl.id>COALESCE(rc.last_read_log_id,0)").first();
      const pending = await env.DB.prepare("SELECT COUNT(*) AS c FROM queue_pending_updates WHERE status=0").first();
      const failed = await env.DB.prepare("SELECT COUNT(*) AS c FROM failed_updates WHERE replayed_at IS NULL").first();
      const groups = await env.DB.prepare("SELECT COUNT(*) AS c FROM chats WHERE chat_type IN ('group','supergroup') AND enabled=1").first();
      const migration = await env.DB.prepare("SELECT MAX(id) AS version FROM schema_migrations").first();
      return json(200, { users:users&&users.c||0, chat_logs:logs&&logs.c||0, conversations:conversations&&conversations.c||0, unread:unread&&unread.c||0, pending_updates:pending&&pending.c||0, failed_updates:failed&&failed.c||0, active_groups:groups&&groups.c||0, schema_version:migration&&migration.version||0, ai_model:defaultModel?defaultModel.label:null, ai_configured:!!defaultModel, configured_models:models.filter((item)=>item.enabled&&item.has_api_key).length });
    } catch (e) {
      return json(500, { error: e.message });
    }
  }

  return json(404, { error: "not_found" });
}

function safeParse(raw) {
  if (!raw) return {};
  try { return JSON.parse(raw); } catch (e) { return {}; }
}
