// @ts-nocheck — existing panel API contracts are progressively typed.
// Standalone web admin panel HTTP API — password-gated.
import { now } from "../utils.js";
import { sendMessageReturn } from "../telegram.js";
import { parseGroqApiKeys } from "../groq/config.js";
import { tg } from "../telegram.js";
import {
  isPanelConfigured, verifyPassword, createSession, destroySession,
  requireAdminSession, sessionCookieHeader, clearSessionCookieHeader,
  readSessionCookie, json
} from "./auth.js";
import {
  listPrivateChatUsers, listGroupChats, listChatMessages, logChatMessage
} from "../db/chat-logs.js";
import { isAdmin } from "../utils.js";
import { ensureSchema } from "../db/schema.js";
import { createBroadcast, calculateBroadcastTargets, startBroadcast, pauseBroadcast, resumeBroadcast, cancelBroadcast, listBroadcasts } from "../broadcast.js";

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


  // Model/provider/key management is outside the panel's approved
  // scope (conversation reading + outbound messaging only). Denied
  // server-side, not merely hidden in the UI. Nyra uses one fixed
  // Groq model; keys are configured only as the GROQ_API_KEYS secret.
  if (path === "/admin-api/models" || path.startsWith("/admin-api/models/")) {
    return json(403, { error: "forbidden_scope" });
  }

  // Maintenance is outside the panel's approved scope.
  if (path === "/admin-api/maintenance") {
    return json(403, { error: "forbidden_scope" });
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
  if(path==="/admin-api/broadcasts"&&request.method==="POST"){let body;try{body=await request.json();}catch{return json(400,{error:"invalid_json"});}const message=String(body.message||"").trim(),targetType=String(body.target_type||"");if(!message||message.length>4000)return json(400,{error:"invalid_message"});if(!["all_users","active_users","all_chats","selected_private","selected_groups","all_private","all_groups","global"].includes(targetType))return json(400,{error:"invalid_target"});const targetFilter=Array.isArray(body.recipient_ids)?JSON.stringify(body.recipient_ids):(typeof body.target_filter==="string"?body.target_filter:null);try{await ensureSchema(env);const adminId=Number(String(env.ADMIN_IDS||"").split(",")[0].trim());const created=await createBroadcast(env,adminId,message,targetType,targetFilter);const targets=await calculateBroadcastTargets(env,targetType,null);return json(201,{ok:true,broadcast_id:created.broadcastId,preview_count:targets.length});}catch(error){return json(400,{error:error instanceof Error?error.message:"broadcast_create_failed"});}}
  const broadcastPrefix="/admin-api/broadcasts/";
  const broadcastId=path.startsWith(broadcastPrefix)?path.slice(broadcastPrefix.length):"";
  const broadcastMatch=/^[A-Za-z0-9_-]{1,64}$/.test(broadcastId)?[null,broadcastId]:null;
  if(broadcastMatch&&request.method==="POST"){try{await ensureSchema(env);const adminId=Number(String(env.ADMIN_IDS||"").split(",")[0].trim());const result=await startBroadcast(env,ctx,broadcastMatch[1],adminId);return json(202,{ok:true,total_count:result.totalCount});}catch(error){return json(400,{error:error instanceof Error?error.message:"broadcast_start_failed"});}}
  if(broadcastMatch&&request.method==="PATCH"){let body;try{body=await request.json();}catch{return json(400,{error:"invalid_json"});}try{const adminId=Number(String(env.ADMIN_IDS||"").split(",")[0].trim());let result;if(body.action==="pause")result=await pauseBroadcast(env,broadcastMatch[1],adminId);else if(body.action==="resume")result=await resumeBroadcast(env,ctx,broadcastMatch[1],adminId);else if(body.action==="cancel")result=await cancelBroadcast(env,broadcastMatch[1],adminId);else return json(400,{error:"invalid_action"});return json(200,{ok:true,...result});}catch(error){return json(400,{error:error instanceof Error?error.message:"broadcast_update_failed"});}}

  // User profiles, memory, preferences and settings are outside the
  // panel's approved scope. Conversation history for a user remains
  // available via /admin-api/users/:id/messages below (read-only).
  // Denied server-side, not merely hidden in the UI.
  if (path === "/admin-api/users" || path.match(/^\/admin-api\/users\/(-?\d+)(\/avatar)?$/)) {
    return json(403, { error: "forbidden_scope" });
  }

  const groupPathPrefix="/admin-api/groups/";
  const groupIdText=path.startsWith(groupPathPrefix)?path.slice(groupPathPrefix.length):"";
  if(request.method==="PATCH"&&/^-?[0-9]+$/.test(groupIdText)){
    return json(403, { error: "forbidden_scope" });
  }
  if(false && request.method==="PATCH"&&/^-?[0-9]+$/.test(groupIdText)){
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

  // Failed-update replay is unrelated maintenance, outside the
  // panel's approved scope.
  if (path === "/admin-api/failed-updates" || path.startsWith("/admin-api/failed-updates/")) {
    return json(403, { error: "forbidden_scope" });
  }

  // GET /admin-api/stats
  if (path === "/admin-api/stats" && request.method === "GET") {
    try {
      await ensureSchema(env);
      const users = await env.DB.prepare("SELECT COUNT(*) AS c FROM users").first();
      const logs = await env.DB.prepare("SELECT COUNT(*) AS c FROM chat_logs").first();
      let groqConfigured = false;
      try { groqConfigured = parseGroqApiKeys(env.GROQ_API_KEYS).length > 0; } catch {}
      const conversations = await env.DB.prepare("SELECT COUNT(DISTINCT chat_id) AS c FROM chat_logs").first();
      const unread = await env.DB.prepare("SELECT COUNT(*) AS c FROM chat_logs cl LEFT JOIN inbox_read_cursors rc ON rc.chat_id=cl.chat_id WHERE cl.role='user' AND cl.id>COALESCE(rc.last_read_log_id,0)").first();
      const pending = await env.DB.prepare("SELECT COUNT(*) AS c FROM queue_pending_updates WHERE status=0").first();
      const failed = await env.DB.prepare("SELECT COUNT(*) AS c FROM failed_updates WHERE replayed_at IS NULL").first();
      const groups = await env.DB.prepare("SELECT COUNT(*) AS c FROM chats WHERE chat_type IN ('group','supergroup') AND enabled=1").first();
      const migration = await env.DB.prepare("SELECT MAX(id) AS version FROM schema_migrations").first();
      return json(200, { users:users&&users.c||0, chat_logs:logs&&logs.c||0, conversations:conversations&&conversations.c||0, unread:unread&&unread.c||0, pending_updates:pending&&pending.c||0, failed_updates:failed&&failed.c||0, active_groups:groups&&groups.c||0, schema_version:migration&&migration.version||0, ai_model:"Groq Qwen3.8 27B", ai_configured:groqConfigured });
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
