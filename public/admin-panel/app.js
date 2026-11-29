(function () {
  const $ = (id) => document.getElementById(id);
  const loginView = $("login-view");
  const appView = $("app-view");
  const loginForm = $("login-form");
  const loginError = $("login-error");
  const userList = $("user-list");
  const userDetail = $("user-detail");
  const groupList = $("group-list");
  const groupDetail = $("group-detail");
  const statsEl = $("stats");

  function theme(name) {
    if (name) document.documentElement.setAttribute("data-theme", name);
    else {
      const cur = document.documentElement.getAttribute("data-theme") || "dark";
      document.documentElement.setAttribute("data-theme", cur === "dark" ? "light" : "dark");
    }
    localStorage.setItem("nyra_admin_theme", document.documentElement.getAttribute("data-theme"));
  }
  theme(localStorage.getItem("nyra_admin_theme") || "dark");
  document.querySelectorAll("[data-theme]").forEach((btn) => {
    btn.addEventListener("click", () => theme(btn.getAttribute("data-theme")));
  });
  document.querySelectorAll("[data-theme-toggle]").forEach((btn) => {
    btn.addEventListener("click", () => theme());
  });

  async function api(path, options) {
    const opts = options || {};
    const res = await fetch(path, {
      method: opts.method || "GET",
      headers: Object.assign({ "content-type": "application/json" }, opts.headers || {}),
      body: opts.body != null ? JSON.stringify(opts.body) : undefined,
      credentials: "same-origin"
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 401 && path !== "/admin-api/login" && path !== "/admin-api/me") {
        appView.hidden = true;
        loginView.hidden = false;
      }
      const err = new Error(data.error || res.statusText || "request_failed");
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  function fmtTime(ts) {
    if (!ts) return "—";
    try {
      return new Date(Number(ts) * 1000).toLocaleString("fa-IR", { timeZone: "Asia/Tehran" });
    } catch (e) {
      return String(ts);
    }
  }

  function escapeHtml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  async function showApp() {
    loginView.hidden = true;
    appView.hidden = false;
    await Promise.all([loadStats(), loadInbox(), loadUsers(), loadGroups(), loadModels(), loadMaintenance(), loadBroadcasts(), loadFailedUpdates()]);
  }

  async function loadFailedUpdates(){const host=$("failed-list");if(!host)return;try{const data=await api("/admin-api/failed-updates?limit=30");host.innerHTML="";const rows=data.items||[];if(!rows.length){host.innerHTML="<p class='muted'>هیچ رویداد ناموفقی ثبت نشده. عالیه.</p>";return;}rows.forEach(row=>{const card=document.createElement("div");card.className="failed-card";const title=document.createElement("strong");title.textContent="Update #"+row.update_id+" · Chat "+row.chat_id;const body=document.createElement("p");body.textContent=row.message_text||"بدون متن";const detail=document.createElement("small");detail.textContent=String(row.error_info||"").slice(0,240);card.append(title,body,detail);if(!row.replayed_at){const button=document.createElement("button");button.className="btn";button.textContent="ارسال مجدد";button.addEventListener("click",async()=>{if(!confirm("این رویداد دوباره وارد صف پردازش شود؟"))return;button.disabled=true;try{await api("/admin-api/failed-updates/"+row.id+"/replay",{method:"POST"});await loadFailedUpdates();}catch(error){alert("ارسال مجدد ناموفق بود: "+error.message);}finally{button.disabled=false;}});card.appendChild(button);}host.appendChild(card);});}catch(error){host.textContent="دریافت DLQ ناموفق بود: "+error.message;}}
  $("failed-refresh").addEventListener("click",loadFailedUpdates);

  async function loadStats() {
    try {
      const s = await api("/admin-api/stats");
      statsEl.textContent = "کاربر " + s.users + " · گفتگو " + s.conversations + " · مدل " + (s.ai_model || "تنظیم‌نشده");
      const host=$("dashboard-grid");if(host){const metrics=[["کاربران",s.users,"👤"],["گفتگوها",s.conversations,"◉"],["خوانده‌نشده",s.unread,"✉"],["صف پردازش",s.pending_updates,"⌁"],["خطاهای DLQ",s.failed_updates,"⚠"],["گروه‌های فعال",s.active_groups,"◎"]];host.innerHTML="";metrics.forEach(([label,value,icon])=>{const card=document.createElement("div");card.className="metric-card";const glyph=document.createElement("span");glyph.className="metric-icon";glyph.textContent=icon;const name=document.createElement("span");name.textContent=label;const number=document.createElement("strong");number.textContent=Number(value||0).toLocaleString("fa-IR");card.append(glyph,name,number);host.appendChild(card);});}
      if($("dashboard-model"))$("dashboard-model").textContent=s.ai_model||"مدل مرکزی پیکربندی نشده";if($("dashboard-schema"))$("dashboard-schema").textContent="Migration "+String(s.schema_version||0);
    } catch (e) {
      statsEl.textContent = "";
    }
  }

  async function loadInbox(q){const list=$("inbox-list"),summary=$("inbox-summary");if(!list)return;try{const data=await api("/admin-api/inbox?limit=100"+(q?"&q="+encodeURIComponent(q):""));const rows=data.conversations||[];list.innerHTML="";const unread=rows.reduce((n,row)=>n+Number(row.unread_count||0),0);summary.textContent=rows.length+" گفتگو · "+unread+" پیام خوانده‌نشده";if(!rows.length)list.innerHTML="<p class='muted center'>گفتگویی پیدا نشد.</p>";rows.forEach(row=>{const item=document.createElement("button");item.type="button";item.className="list-item inbox-item"+(Number(row.unread_count)?" unread":"");item.innerHTML="<span class='avatar'>"+(row.chat_type==="private"?"◉":"◎")+"</span><span class='meta'><strong>"+escapeHtml(row.chat_id)+"</strong><span>"+escapeHtml(row.last_user_message||row.chat_type||"گفتگو")+"</span></span>"+(Number(row.unread_count)?"<b class='unread-count'>"+Number(row.unread_count)+"</b>":"");item.addEventListener("click",()=>openInboxChat(row.chat_id,item));list.appendChild(item);});}catch(error){summary.textContent="خطا در دریافت Inbox: "+error.message;}}
  async function openInboxChat(chatId,item){document.querySelectorAll("#inbox-list .list-item").forEach(n=>n.classList.remove("active"));if(item)item.classList.add("active");const host=$("inbox-detail");host.innerHTML="<p class='muted center'>در حال بارگذاری...</p>";try{const data=await api("/admin-api/inbox/"+encodeURIComponent(chatId)+"/messages?limit=100&open=1");host.innerHTML="<div class='inbox-chat-head'><div><span class='eyebrow'>CONVERSATION</span><h2>"+escapeHtml(chatId)+"</h2></div><span class='badge'>ذخیره‌شده در D1</span></div><button type='button' class='btn ghost load-older' id='inbox-load-older'>پیام‌های قدیمی‌تر</button><div class='chat-box inbox-chat' id='inbox-chat'></div>";const box=$("inbox-chat"),older=$("inbox-load-older");let beforeId=data.next_before_id;const appendMessages=(messages,prepend)=>{(messages||[]).forEach(m=>{const b=document.createElement("div");b.className="bubble "+(m.role==="assistant"?"assistant":"user");b.innerHTML=escapeHtml(m.content||"")+"<span class='when'>"+fmtTime(m.created_at)+(m.media_type?" · "+escapeHtml(m.media_type):"")+"</span>";if(prepend)box.insertBefore(b,box.firstChild);else box.appendChild(b);});};appendMessages(data.messages,false);box.scrollTop=box.scrollHeight;older.disabled=!beforeId;older.addEventListener("click",async()=>{if(!beforeId)return;older.disabled=true;const oldHeight=box.scrollHeight;try{const olderData=await api("/admin-api/inbox/"+encodeURIComponent(chatId)+"/messages?limit=100&before_id="+encodeURIComponent(beforeId));appendMessages(olderData.messages,true);beforeId=olderData.next_before_id;older.disabled=!beforeId;box.scrollTop=box.scrollHeight-oldHeight;}catch(error){older.disabled=false;alert("بارگذاری پیام‌های قدیمی‌تر ناموفق بود: "+error.message);}});await loadInbox($("inbox-search").value.trim());}catch(error){host.innerHTML="<p class='error'>"+escapeHtml(error.message)+"</p>";}}
  $("inbox-refresh").addEventListener("click",()=>loadInbox($("inbox-search").value.trim()));let inboxTimer;$("inbox-search").addEventListener("input",()=>{clearTimeout(inboxTimer);inboxTimer=setTimeout(()=>loadInbox($("inbox-search").value.trim()),250);});
  async function loadUsers(q) {
    const data = await api("/admin-api/users?limit=100" + (q ? "&q=" + encodeURIComponent(q) : ""));
    userList.innerHTML = "";
    (data.users || []).forEach((u) => {
      const el = document.createElement("div");
      el.className = "list-item";
      el.dataset.id = u.telegram_id;
      const name = u.preferred_name || u.first_name || u.username || u.telegram_id;
      el.innerHTML =
        '<div class="avatar" data-avatar="' + u.telegram_id + '">' + escapeHtml(String(name).slice(0, 1)) + "</div>" +
        '<div class="meta"><strong>' + escapeHtml(name) + '</strong>' +
        '<span>@' + escapeHtml(u.username || "—") + " · " + u.telegram_id + "</span></div>";
      el.addEventListener("click", () => openUser(u.telegram_id, el));
      userList.appendChild(el);
    });
  }

  async function openUser(id, el) {
    document.querySelectorAll("#user-list .list-item").forEach((n) => n.classList.remove("active"));
    if (el) el.classList.add("active");
    userDetail.innerHTML = "<p class='muted center'>در حال بارگذاری...</p>";
    let data;
    try {
      data = await api("/admin-api/users/" + id);
    } catch (err) {
      userDetail.innerHTML = "<p class='error center'>خطا در بارگذاری کاربر</p>";
      return;
    }
    const u = data.user;
    const memory = data.memory || {};
    let msgs = { messages: [] };
    try { msgs = await api("/admin-api/users/" + id + "/messages?limit=80"); } catch (e) {}
    userDetail.innerHTML =
      '<div class="detail-grid">' +
      '<div style="display:flex;gap:14px;align-items:center">' +
      '<div class="avatar" style="width:64px;height:64px" id="detail-avatar">' + escapeHtml(String(u.first_name || "?").slice(0, 1)) + "</div>" +
      "<div><h2 style='margin:0'>" + escapeHtml(u.preferred_name || u.first_name || "") + "</h2>" +
      "<div class='muted'>@" + escapeHtml(u.username || "—") + " · <code>" + u.telegram_id + "</code></div></div></div>" +
      '<div class="kv">' +
      "<div>شخصیت</div><div>" + escapeHtml(u.personality_id || "—") + "</div>" +
      "<div>حافظه</div><div>" + escapeHtml(u.memory_mode || "—") + "</div>" +
      "<div>locale</div><div>" + escapeHtml(u.locale || u.language_code || "—") + "</div>" +
      "<div>آخرین پیام</div><div>" + fmtTime(u.last_seen_at) + "</div>" +
      "<div>مسدود</div><div>" + (data.blocked ? "بله" : "خیر") + "</div>" +
      "</div>" +
      "<h3>مموری</h3><div class='memory-box'>" + escapeHtml(JSON.stringify(memory, null, 2)) + "</div>" +
      (u.custom_instructions ? "<h3>دستورالعمل سفارشی</h3><div class='memory-box'>" + escapeHtml(u.custom_instructions) + "</div>" : "") +
      '<div class="actions">' +
      '<button class="btn" id="btn-block">' + (data.blocked ? "رفع مسدودیت" : "مسدود کردن") + "</button>" +
      '<button class="btn primary" id="btn-msg" style="width:auto">ارسال پیام</button>' +
      "</div>" +
      "<h3>چت خصوصی</h3><div class='chat-box' id='user-chat'></div>" +
      "</div>";

    const av = new Image();
    av.src = "/admin-api/users/" + id + "/avatar";
    av.onload = function () {
      const box = $("detail-avatar");
      if (box) { box.innerHTML = ""; box.appendChild(av); }
    };

    const chatBox = $("user-chat");
    (msgs.messages || []).forEach((m) => {
      const b = document.createElement("div");
      b.className = "bubble " + (m.role === "assistant" ? "assistant" : "user");
      b.innerHTML = escapeHtml(m.content || "") + '<span class="when">' + fmtTime(m.created_at) + (m.media_type ? " · " + m.media_type : "") + "</span>";
      chatBox.appendChild(b);
    });
    chatBox.scrollTop = chatBox.scrollHeight;

    $("btn-block").onclick = async function () {
      try {
        await api("/admin-api/users/" + id, { method: "PATCH", body: { blocked: !data.blocked } });
        openUser(id, el);
      } catch (err) {
        alert(err.status === 400 ? "نمی‌توان ادمین را مسدود کرد" : (err.message || "خطا"));
      }
    };
    $("btn-msg").onclick = function () {
      activateTab("broadcast");
      $("send-target").value = "one";
      $("send-id").value = String(id);
      $("send-text").focus();
    };
  }

  async function loadGroups() {
    const data = await api("/admin-api/groups?limit=100");
    groupList.innerHTML = "";
    (data.groups || []).forEach((g) => {
      const el = document.createElement("div");
      el.className = "list-item";
      el.innerHTML =
        '<div class="avatar">G</div><div class="meta"><strong>' +
        escapeHtml(g.title || g.chat_id) +
        "</strong><span>" + escapeHtml(g.chat_type || "group") + " · " + g.chat_id +
        " · لاگ " + (g.log_count || 0) + "</span></div>";
      el.addEventListener("click", async () => {
        document.querySelectorAll("#group-list .list-item").forEach((n) => n.classList.remove("active"));
        el.classList.add("active");
        const msgs = await api("/admin-api/chats/" + g.chat_id + "/messages?limit=100");
        groupDetail.innerHTML = "<h2>" + escapeHtml(g.title || String(g.chat_id)) + "</h2>" +
          "<p class='muted'>فقط پیام‌های تریگرشده / پاسخ نایرا</p><div class='chat-box' id='group-chat'></div>";
        const box = $("group-chat");
        (msgs.messages || []).forEach((m) => {
          const b = document.createElement("div");
          b.className = "bubble " + (m.role === "assistant" ? "assistant" : "user");
          b.innerHTML = escapeHtml(m.content || "") + '<span class="when">' + fmtTime(m.created_at) + "</span>";
          box.appendChild(b);
        });
        box.scrollTop = box.scrollHeight;
        const toggle=document.createElement("button");toggle.className="btn";toggle.textContent=g.enabled?"غیرفعال‌کردن گروه":"فعال‌کردن گروه";toggle.addEventListener("click",async()=>{toggle.disabled=true;try{await api("/admin-api/groups/"+encodeURIComponent(g.chat_id),{method:"PATCH",body:{enabled:!g.enabled}});await loadGroups();}catch(error){alert("تغییر وضعیت گروه ناموفق بود: "+error.message);}finally{toggle.disabled=false;}});groupDetail.appendChild(toggle);
      });
      groupList.appendChild(el);
    });
  }



  async function loadModels() {
    const host = $("model-list");
    if (!host) return;
    host.innerHTML = "<p class='muted'>در حال بارگذاری...</p>";
    try {
      const data = await api("/admin-api/models");
      host.innerHTML = "";
      (data.models || []).forEach((m) => {
        const card = document.createElement("div");
        card.className = "model-card";
        if (m.provider === "cloudflare") {
          card.innerHTML =
            "<div class='model-head'><strong>" + escapeHtml(m.label) + "</strong><span class='muted'>Workers AI · بایندینگ داخلی</span></div>" +
            "<div class='model-fields'>" +
            "<label><input data-field='enabled' type='checkbox' " + (m.enabled ? "checked" : "") + " /> " + (m.enabled ? "روشن" : "خاموش") + "</label>" +
            "<span class='muted'>" + (m.fallback_only ? "فقط جایگزین خودکار هنگام 429 از Groq" : "قابل انتخاب توسط کاربران پس از فعال‌سازی") + "</span>" +
            "</div><div class='model-actions'><span class='muted' data-result>" +
            (m.binding_available ? "بایندینگ متصل است؛ نیازی به API Key یا Base URL نیست." : "بایندینگ AI هنوز در Worker در دسترس نیست.") +
            "</span></div>";
          const toggle = card.querySelector("[data-field='enabled']");
          toggle.addEventListener("change", async () => {
            const desired = toggle.checked;
            toggle.disabled = true;
            card.querySelector("[data-result]").textContent = "در حال ذخیره...";
            try {
              await api("/admin-api/models/" + encodeURIComponent(m.id), { method: "PATCH", body: { enabled: desired } });
              await loadModels();
            } catch (err) {
              toggle.checked = !desired;
              card.querySelector("[data-result]").textContent = "خطا: " + err.message;
            } finally {
              toggle.disabled = false;
            }
          });
          host.appendChild(card);
          return;
        }
        card.innerHTML =
          "<div class='model-head'><strong>" + escapeHtml(m.label) + "</strong><span class='muted'>" +
          escapeHtml(m.provider) + " · " + escapeHtml(m.model) + "</span></div>" +
          "<div class='model-fields'>" +
          "<label>Base URL<input data-field='base_url' type='url' value='" + escapeHtml(m.base_url || "") + "' /></label>" +
          "<label>API Key<input data-field='api_key' type='password' autocomplete='new-password' placeholder='" +
          (m.has_api_key ? "ذخیره شده؛ خالی بگذارید تا حفظ شود" : "کلید API") + "' /></label>" +
          "<label><input data-field='enabled' type='checkbox' " + (m.enabled ? "checked" : "") + " /> فعال</label>" +
          (m.fallback_only ? "<span class='muted'>فقط جایگزین خودکار در 429</span>" :
            "<label><input data-field='user_selectable' type='checkbox' " + (m.user_selectable ? "checked" : "") + " /> قابل انتخاب برای همه</label>") +
          "<label><input data-field='supports_vision' type='checkbox' " + (m.supports_vision ? "checked" : "") + " /> تصویر</label>" +
          (!m.fallback_only && m.user_selectable ? "<label><input data-field='is_default' type='checkbox' " + (m.is_default ? "checked" : "") + " /> مدل پیش‌فرض</label>" : "") +
          "</div><div class='model-actions'><button type='button' class='btn primary' data-save>ذخیره</button>" +
          (!m.builtin ? "<button type='button' class='btn danger' data-delete>حذف</button>" : "") +
          "<span class='muted' data-result>" + (m.has_api_key ? "کلید تنظیم شده" : "کلید تنظیم نشده") + "</span></div>";
        const field = (name) => card.querySelector("[data-field='" + name + "']");
        card.querySelector("[data-save]").addEventListener("click", async () => {
          const result = card.querySelector("[data-result]");
          const body = {
            base_url: field("base_url").value,
            enabled: field("enabled").checked,
            supports_vision: field("supports_vision").checked,
            is_default: !!(field("is_default") && field("is_default").checked)
          };
          const visibility = field("user_selectable");
          if (visibility) body.user_selectable = visibility.checked;
          const key = field("api_key").value.trim();
          if (key) body.api_key = key;
          result.textContent = "در حال ذخیره...";
          try {
            await api("/admin-api/models/" + encodeURIComponent(m.id), { method: "PATCH", body });
            await loadModels();
          } catch (err) { result.textContent = "خطا: " + err.message; }
        });
        const remove = card.querySelector("[data-delete]");
        if (remove) remove.addEventListener("click", async () => {
          if (!confirm("این مدل سفارشی حذف شود؟")) return;
          try { await api("/admin-api/models/" + encodeURIComponent(m.id), { method: "DELETE" }); await loadModels(); }
          catch (err) { card.querySelector("[data-result]").textContent = "خطا: " + err.message; }
        });
        host.appendChild(card);
      });
    } catch (err) {
      host.innerHTML = "<p class='error'>خطا در دریافت مدل‌ها: " + escapeHtml(err.message) + "</p>";
    }
  }

  async function loadMaintenance() {
    const status = $("maintenance-status"), button = $("maintenance-toggle");
    if (!status || !button) return;
    try {
      const data = await api("/admin-api/maintenance");
      status.textContent = data.enabled ? "🔴 تعمیرات روشن است؛ پیام‌های عادی متوقف شده‌اند." : "🟢 تعمیرات خاموش است.";
      button.textContent = data.enabled ? "خاموش کردن تعمیرات" : "روشن کردن تعمیرات";
      button.dataset.enabled = data.enabled ? "true" : "false";
    } catch (err) { status.textContent = "وضعیت تعمیرات دریافت نشد: " + err.message; }
  }

  $("models-refresh").addEventListener("click", () => Promise.all([loadModels(), loadMaintenance()]));
  $("model-create-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const result = $("model-create-result");
    result.textContent = "در حال افزودن...";
    try {
      await api("/admin-api/models", { method: "POST", body: {
        label: $("new-model-label").value.trim(), model: $("new-model-id").value.trim(),
        base_url: $("new-model-url").value.trim(), api_key: $("new-model-key").value,
        supports_vision: $("new-model-vision").checked, user_selectable: $("new-model-selectable").checked
      }});
      $("model-create-form").reset();
      result.textContent = "مدل اضافه شد؛ برای فعال‌سازی آن را از فهرست روشن کنید.";
      await loadModels();
    } catch (err) { result.textContent = "خطا: " + err.message; }
  });
  $("maintenance-toggle").addEventListener("click", async () => {
    const button = $("maintenance-toggle"), enabled = button.dataset.enabled !== "true";
    button.disabled = true;
    try { await api("/admin-api/maintenance", { method: "PATCH", body: { enabled } }); await loadMaintenance(); }
    catch (err) { $("maintenance-status").textContent = "خطا: " + err.message; }
    finally { button.disabled = false; }
  });

  // Tabs (bottom nav — White Panel style)
  function activateTab(name) {
    document.querySelectorAll("#bottom-nav button").forEach((b) => {
      b.classList.toggle("active", b.getAttribute("data-tab") === name);
    });
    document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
    const tab = $("tab-" + name);
    if (tab) tab.classList.add("active");
  }
  document.querySelectorAll("#bottom-nav button").forEach((btn) => {
    btn.addEventListener("click", () => activateTab(btn.getAttribute("data-tab")));
  });

  loginForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    loginError.hidden = true;
    try {
      await api("/admin-api/login", { method: "POST", body: { password: $("password").value } });
      await showApp();
    } catch (err) {
      loginError.hidden = false;
      if (err.status === 401) loginError.textContent = "رمز اشتباه است";
      else if (err.status === 429) loginError.textContent = "تلاش زیاد — کمی صبر کنید";
      else if (err.status === 503) loginError.textContent = "پنل پیکربندی نشده یا KV در دسترس نیست";
      else loginError.textContent = err.message || "خطا";
    }
  });

  $("logout-btn").addEventListener("click", async () => {
    try { await api("/admin-api/logout", { method: "POST" }); } catch (e) {}
    appView.hidden = true;
    loginView.hidden = false;
  });

  let searchTimer;
  $("user-search").addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => loadUsers($("user-search").value.trim()).catch(() => {}), 250);
  });

  $("send-form").addEventListener("submit",async(e)=>{e.preventDefault();const target=$("send-target").value,message=$("send-text").value.trim(),result=$("send-result");if(!message){result.textContent="متن پیام را وارد کن.";return;}result.textContent="در حال آماده‌سازی...";try{if(target==="campaign"){const created=await api("/admin-api/broadcasts",{method:"POST",body:{message,target_type:"all_users"}});const approved=confirm("این پیام برای "+created.preview_count+" کاربر غیرمسدود آماده شده. کمپین شروع شود؟");if(!approved){result.textContent="پیش‌نویس ذخیره شد؛ هنوز ارسال نشده است.";await loadBroadcasts();return;}const started=await api("/admin-api/broadcasts/"+encodeURIComponent(created.broadcast_id),{method:"POST"});result.textContent="کمپین شروع شد · مخاطب: "+started.total_count;await loadBroadcasts();}else{const sent=await api("/admin-api/send",{method:"POST",body:{telegram_id:Number($("send-id").value),text:message}});result.textContent="ارسال شد · message_id="+sent.message_id;}}catch(error){result.textContent="خطا: "+(error.message||"send_failed");}});
  async function loadBroadcasts(){const host=$("campaign-list");if(!host)return;try{const data=await api("/admin-api/broadcasts");host.innerHTML="<h3>کمپین‌های اخیر</h3>";(data.broadcasts||[]).forEach(item=>{const card=document.createElement("div");card.className="campaign-card";card.innerHTML="<strong>"+escapeHtml(item.status)+" · "+escapeHtml(item.target_type)+"</strong><p>"+escapeHtml(item.message)+"</p><small>"+Number(item.sent_count||0)+" ارسال · "+Number(item.failed_count||0)+" ناموفق · "+Number(item.total_count||0)+" مخاطب</small>";if(["running","paused","draft"].includes(item.status)){const actions=document.createElement("div");actions.className="actions";const button=document.createElement("button");button.className="btn";button.textContent=item.status==="running"?"مکث":"ادامه";button.addEventListener("click",async()=>{await api("/admin-api/broadcasts/"+encodeURIComponent(item.broadcast_id),{method:"PATCH",body:{action:item.status==="running"?"pause":"resume"}});await loadBroadcasts();});actions.appendChild(button);const cancel=document.createElement("button");cancel.className="btn danger";cancel.textContent="لغو";cancel.addEventListener("click",async()=>{if(confirm("کمپین لغو شود؟")){await api("/admin-api/broadcasts/"+encodeURIComponent(item.broadcast_id),{method:"PATCH",body:{action:"cancel"}});await loadBroadcasts();}});actions.appendChild(cancel);card.appendChild(actions);}host.appendChild(card);});}catch(error){host.textContent="تاریخچه کمپین‌ها در دسترس نیست: "+error.message;}}

  $("send-target").addEventListener("change", () => {
    $("send-id").style.display = $("send-target").value === "one" ? "block" : "none";
  });

  // Session bootstrap
  api("/admin-api/me").then(showApp).catch(() => {
    loginView.hidden = false;
    appView.hidden = true;
  });
})();
