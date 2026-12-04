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
    await Promise.all([loadStats(), loadInbox(), loadGroups(), loadBroadcasts()]);
  }

  async function loadStats() {
    try {
      const s = await api("/admin-api/stats");
      statsEl.textContent = "کاربر " + s.users + " · گفتگو " + s.conversations + " · مدل " + (s.ai_model || "تنظیم‌نشده");
      const host=$("dashboard-grid");if(host){const metrics=[["کاربران",s.users,"👤"],["گفتگوها",s.conversations,"◉"],["خوانده‌نشده",s.unread,"✉"],["صف پردازش",s.pending_updates,"⌁"],["گروه‌های فعال",s.active_groups,"◎"]];host.innerHTML="";metrics.forEach(([label,value,icon])=>{const card=document.createElement("div");card.className="metric-card";const glyph=document.createElement("span");glyph.className="metric-icon";glyph.textContent=icon;const name=document.createElement("span");name.textContent=label;const number=document.createElement("strong");number.textContent=Number(value||0).toLocaleString("fa-IR");card.append(glyph,name,number);host.appendChild(card);});}
      if($("dashboard-model"))$("dashboard-model").textContent=s.ai_model||"مدل مرکزی پیکربندی نشده";if($("dashboard-schema"))$("dashboard-schema").textContent="Migration "+String(s.schema_version||0);
    } catch (e) {
      statsEl.textContent = "";
    }
  }

  async function loadInbox(q){const list=$("inbox-list"),summary=$("inbox-summary");if(!list)return;try{const data=await api("/admin-api/inbox?limit=100"+(q?"&q="+encodeURIComponent(q):""));const rows=data.conversations||[];list.innerHTML="";const unread=rows.reduce((n,row)=>n+Number(row.unread_count||0),0);summary.textContent=rows.length+" گفتگو · "+unread+" پیام خوانده‌نشده";if(!rows.length)list.innerHTML="<p class='muted center'>گفتگویی پیدا نشد.</p>";rows.forEach(row=>{const item=document.createElement("button");item.type="button";item.className="list-item inbox-item"+(Number(row.unread_count)?" unread":"");item.innerHTML="<span class='avatar'>"+(row.chat_type==="private"?"◉":"◎")+"</span><span class='meta'><strong>"+escapeHtml(row.chat_id)+"</strong><span>"+escapeHtml(row.last_user_message||row.chat_type||"گفتگو")+"</span></span>"+(Number(row.unread_count)?"<b class='unread-count'>"+Number(row.unread_count)+"</b>":"");item.addEventListener("click",()=>openInboxChat(row.chat_id,item));list.appendChild(item);});}catch(error){summary.textContent="خطا در دریافت Inbox: "+error.message;}}
  async function openInboxChat(chatId,item){document.querySelectorAll("#inbox-list .list-item").forEach(n=>n.classList.remove("active"));if(item)item.classList.add("active");const host=$("inbox-detail");host.innerHTML="<p class='muted center'>در حال بارگذاری...</p>";try{const data=await api("/admin-api/inbox/"+encodeURIComponent(chatId)+"/messages?limit=100&open=1");host.innerHTML="<div class='inbox-chat-head'><div><span class='eyebrow'>CONVERSATION</span><h2>"+escapeHtml(chatId)+"</h2></div><span class='badge'>ذخیره‌شده در D1</span></div><button type='button' class='btn ghost load-older' id='inbox-load-older'>پیام‌های قدیمی‌تر</button><div class='chat-box inbox-chat' id='inbox-chat'></div>";const box=$("inbox-chat"),older=$("inbox-load-older");let beforeId=data.next_before_id;const appendMessages=(messages,prepend)=>{(messages||[]).forEach(m=>{const b=document.createElement("div");b.className="bubble "+(m.role==="assistant"?"assistant":"user");b.innerHTML=escapeHtml(m.content||"")+"<span class='when'>"+fmtTime(m.created_at)+(m.media_type?" · "+escapeHtml(m.media_type):"")+"</span>";if(prepend)box.insertBefore(b,box.firstChild);else box.appendChild(b);});};appendMessages(data.messages,false);box.scrollTop=box.scrollHeight;older.disabled=!beforeId;older.addEventListener("click",async()=>{if(!beforeId)return;older.disabled=true;const oldHeight=box.scrollHeight;try{const olderData=await api("/admin-api/inbox/"+encodeURIComponent(chatId)+"/messages?limit=100&before_id="+encodeURIComponent(beforeId));appendMessages(olderData.messages,true);beforeId=olderData.next_before_id;older.disabled=!beforeId;box.scrollTop=box.scrollHeight-oldHeight;}catch(error){older.disabled=false;alert("بارگذاری پیام‌های قدیمی‌تر ناموفق بود: "+error.message);}});await loadInbox($("inbox-search").value.trim());}catch(error){host.innerHTML="<p class='error'>"+escapeHtml(error.message)+"</p>";}}
  $("inbox-refresh").addEventListener("click",()=>loadInbox($("inbox-search").value.trim()));let inboxTimer;$("inbox-search").addEventListener("input",()=>{clearTimeout(inboxTimer);inboxTimer=setTimeout(()=>loadInbox($("inbox-search").value.trim()),250);});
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
      });
      groupList.appendChild(el);
    });
  }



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

  $("send-form").addEventListener("submit",async(e)=>{e.preventDefault();const target=$("send-target").value,message=$("send-text").value.trim(),result=$("send-result");if(!message){result.textContent="متن پیام را وارد کن.";return;}result.textContent="در حال آماده‌سازی...";try{if(target.startsWith("campaign")){const targetType=target.slice("campaign:".length);const ids=$("send-ids").value.split(",").map((v)=>Number(v.trim())).filter((v)=>Number.isFinite(v));const body={message,target_type:targetType};if(targetType.startsWith("selected"))body.recipient_ids=ids;const created=await api("/admin-api/broadcasts",{method:"POST",body});const approved=confirm("این پیام برای "+created.preview_count+" مخاطب واجد شرایط آماده شده. کمپین شروع شود؟");if(!approved){result.textContent="پیش‌نویس ذخیره شد؛ هنوز ارسال نشده است.";await loadBroadcasts();return;}const started=await api("/admin-api/broadcasts/"+encodeURIComponent(created.broadcast_id),{method:"POST"});result.textContent="کمپین شروع شد · مخاطب: "+started.total_count;await loadBroadcasts();}else{const sent=await api("/admin-api/send",{method:"POST",body:{telegram_id:Number($("send-id").value),text:message}});result.textContent="ارسال شد · message_id="+sent.message_id;}}catch(error){result.textContent="خطا: "+(error.message||"send_failed");}});
  async function loadBroadcasts(){const host=$("campaign-list");if(!host)return;try{const data=await api("/admin-api/broadcasts");host.innerHTML="<h3>کمپین‌های اخیر</h3>";(data.broadcasts||[]).forEach(item=>{const card=document.createElement("div");card.className="campaign-card";card.innerHTML="<strong>"+escapeHtml(item.status)+" · "+escapeHtml(item.target_type)+"</strong><p>"+escapeHtml(item.message)+"</p><small>"+Number(item.sent_count||0)+" ارسال · "+Number(item.failed_count||0)+" ناموفق · "+Number(item.total_count||0)+" مخاطب</small>";if(["running","paused","draft"].includes(item.status)){const actions=document.createElement("div");actions.className="actions";const button=document.createElement("button");button.className="btn";button.textContent=item.status==="running"?"مکث":"ادامه";button.addEventListener("click",async()=>{await api("/admin-api/broadcasts/"+encodeURIComponent(item.broadcast_id),{method:"PATCH",body:{action:item.status==="running"?"pause":"resume"}});await loadBroadcasts();});actions.appendChild(button);const cancel=document.createElement("button");cancel.className="btn danger";cancel.textContent="لغو";cancel.addEventListener("click",async()=>{if(confirm("کمپین لغو شود؟")){await api("/admin-api/broadcasts/"+encodeURIComponent(item.broadcast_id),{method:"PATCH",body:{action:"cancel"}});await loadBroadcasts();}});actions.appendChild(cancel);card.appendChild(actions);}host.appendChild(card);});}catch(error){host.textContent="تاریخچه کمپین‌ها در دسترس نیست: "+error.message;}}

  $("send-target").addEventListener("change", () => {
    const v = $("send-target").value;
    $("send-id").style.display = v === "one" ? "block" : "none";
    $("send-ids").style.display = v.startsWith("campaign:selected") ? "block" : "none";
  });

  // Session bootstrap
  api("/admin-api/me").then(showApp).catch(() => {
    loginView.hidden = false;
    appView.hidden = true;
  });
})();
