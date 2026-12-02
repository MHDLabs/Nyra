// Onboarding: language → name → personality → custom_intro (optional) → disclosure → welcome.
// State survives restarts. Bot message ids are tracked so setup chat can be cleaned up.
import type { TelegramUser } from "../../types/telegram.js";
import type { NyraEnv } from "../../types/env.js";
import { now, escapeHtml, isAdmin } from "../utils.js";
import { sendMessage, sendMessageReturn, answerCallback, editMessage, deleteMessage, buildInlineKeyboard, buildMainReplyKeyboard } from "../telegram.js";
import { getUser, upsertUser } from "../db.js";
import { t } from "../i18n/index.js";
import { getAIConfigForUser } from "../providers/registry.js";

const MAX_NAME_LENGTH = 50;
const MAX_CUSTOM_INTRO = 2000;
const ONBOARDING_VERSION = 2;
// Romantic first (default pick order); everyday = id "default".
const PERSONALITIES = ["romantic", "default", "friendly", "funny", "creative"];

export type OnboardingState = {
  step?: string;
  botMsgs?: number[];
  locale?: string;
  personality?: string;
  [key: string]: unknown;
};

export async function getOnboardingState(env: NyraEnv, userId: string | number): Promise<OnboardingState | null> {
  const user = await getUser(env, userId);
  if (!user || !user.onboarding_state) return null;
  try {
    const parsed: unknown = JSON.parse(String(user.onboarding_state));
    if (!parsed || typeof parsed !== "object") return null;
    return parsed as OnboardingState;
  } catch {
    return null;
  }
}

export async function setOnboardingState(env: NyraEnv, userId: string | number, state: OnboardingState): Promise<void> {
  await env.DB.prepare(
    "UPDATE users SET onboarding_state = ?, onboarding_started_at = COALESCE(onboarding_started_at, ?), updated_at = ? WHERE telegram_id = ?"
  ).bind(JSON.stringify(state), now(), now(), userId).run();
}

export async function clearOnboardingState(env: NyraEnv, userId: string | number): Promise<void> {
  await env.DB.prepare(
    "UPDATE users SET onboarding_state = NULL, onboarding_completed = 1, onboarding_version = ?, updated_at = ? WHERE telegram_id = ?"
  ).bind(ONBOARDING_VERSION, now(), userId).run();
}

function trackMsg(state: OnboardingState, messageId: unknown): void {
  if (typeof messageId !== "number") return;
  const list = Array.isArray(state.botMsgs) ? state.botMsgs.slice() : [];
  list.push(messageId);
  state.botMsgs = list.length > 30 ? list.slice(-30) : list;
}

async function sendTracked(env: NyraEnv, chatId: string | number, state: OnboardingState, userId: string | number, text: string, options?: Record<string, unknown>): Promise<unknown> {
  const r = await sendMessageReturn(env, chatId, text, options || {});
  const mid = r && r.ok && r.result ? r.result.message_id : null;
  trackMsg(state, mid);
  await setOnboardingState(env, userId, state);
  return mid;
}

async function cleanupOnboardingMessages(env: NyraEnv, chatId: string | number, state: OnboardingState | null | undefined): Promise<void> {
  const ids = (state && state.botMsgs) || [];
  for (let i = 0; i < ids.length; i++) {
    try { await deleteMessage(env, chatId, ids[i]); } catch (e) {}
  }
}

export async function startOnboarding(env: NyraEnv, chatId: string | number, userId: string | number, from: TelegramUser): Promise<void> {
  await upsertUser(env, from);
  const user = await getUser(env, userId);

  if (user && user.onboarding_completed === 1) {
    const locale = user.locale || "en-US";
    await sendMessage(env, chatId, t(locale, "onboarding.already_complete"), {
      reply_markup: buildMainReplyKeyboard(locale)
    });
    return;
  }

  const state = await getOnboardingState(env, userId);
  if (state && state.step) {
    await continueOnboarding(env, chatId, userId, state.step);
    return;
  }

  const fresh = { step: "language", botMsgs: [] };
  await setOnboardingState(env, userId, fresh);
  const keyboard = buildInlineKeyboard([
    [{ text: "🇮🇷 فارسی", callback_data: "onboard:lang:fa-IR" }],
    [{ text: "🇺🇸 English", callback_data: "onboard:lang:en-US" }]
  ]);
  await sendTracked(env, chatId, fresh, userId,
    "Please choose your language.\n\nلطفاً زبان خود را انتخاب کنید.",
    { reply_markup: keyboard });
}

async function continueOnboarding(env: NyraEnv, chatId: string | number, userId: string | number, step: string): Promise<void> {
  const state = await getOnboardingState(env, userId);
  if (!state) { await startOnboarding(env, chatId, userId, { id: Number(userId) }); return; }

  if (step === "language") {
    const keyboard = buildInlineKeyboard([
      [{ text: "🇮🇷 فارسی", callback_data: "onboard:lang:fa-IR" }],
      [{ text: "🇺🇸 English", callback_data: "onboard:lang:en-US" }]
    ]);
    await sendTracked(env, chatId, state, userId,
      "Please choose your language.\n\nلطفاً زبان خود را انتخاب کنید.",
      { reply_markup: keyboard });
  } else if (step === "name") {
    await sendTracked(env, chatId, state, userId, t(state.locale, "onboarding.name.prompt", { max: MAX_NAME_LENGTH }));
  } else if (step === "personality") {
    await promptPersonality(env, chatId, userId, state);
  } else if (step === "custom_intro") {
    await promptCustomIntro(env, chatId, userId, state);
  } else if (step === "disclosure") {
    await promptDisclosure(env, chatId, userId, state);
  }
}

export async function handleOnboardingCallback(env: NyraEnv, chatId: string | number, userId: string | number, messageId: number | null | undefined, action: string, value: string, queryId: string): Promise<void> {
  const state = await getOnboardingState(env, userId);
  if (!state) {
    await answerCallback(env, queryId, "");
    await editMessage(env, chatId, Number(messageId), t("en-US", "onboarding.restart"));
    await startOnboarding(env, chatId, userId, { id: Number(userId) });
    return;
  }

  await answerCallback(env, queryId, "");
  trackMsg(state, messageId);

  if (action === "lang") {
    state.locale = value;
    state.step = "name";
    await setOnboardingState(env, userId, state);
    await env.DB.prepare("UPDATE users SET locale = ?, updated_at = ? WHERE telegram_id = ?")
      .bind(value, now(), userId).run();
    await editMessage(env, chatId, Number(messageId), value === "fa-IR" ? "🇮🇷 زبان: فارسی" : "🇺🇸 Language: English");
    await sendTracked(env, chatId, state, userId, t(state.locale, "onboarding.name.prompt", { max: MAX_NAME_LENGTH }));
  } else if (action === "personality") {
    if (!PERSONALITIES.includes(value)) return;
    state.personality = value;
    state.step = "custom_intro";
    await setOnboardingState(env, userId, state);
    await env.DB.prepare("UPDATE users SET personality_id = ?, updated_at = ? WHERE telegram_id = ?")
      .bind(value, now(), userId).run();
    const pname = t(state.locale, "onboarding.personality." + value + ".name");
    await editMessage(env, chatId, Number(messageId), t(state.locale, "onboarding.personality.prompt") + "\n\n✓ " + pname);
    await promptCustomIntro(env, chatId, userId, state);
  } else if (action === "intro_skip") {
    state.step = "disclosure";
    await setOnboardingState(env, userId, state);
    await editMessage(env, chatId, Number(messageId), t(state.locale, "onboarding.custom_intro.skip"));
    await promptDisclosure(env, chatId, userId, state);
  } else if (action === "intro_paste") {
    state.awaitingIntro = true;
    await setOnboardingState(env, userId, state);
    await editMessage(env, chatId, Number(messageId), t(state.locale, "onboarding.custom_intro.paste"));
    await sendTracked(env, chatId, state, userId, t(state.locale, "onboarding.custom_intro.prompt"));
  } else if (action === "intro_import") {
    state.awaitingIntro = true;
    await setOnboardingState(env, userId, state);
    await editMessage(env, chatId, Number(messageId), t(state.locale, "onboarding.custom_intro.import"));
    await sendTracked(env, chatId, state, userId, t(state.locale, "onboarding.custom_intro.import_prompt"));
  } else if (action === "accept") {
    state.accepted = true;
    const locale = state.locale || "en-US";
    await cleanupOnboardingMessages(env, chatId, state);
    await clearOnboardingState(env, userId);
    // Default personality if somehow missing
    if (!state.personality) {
      await env.DB.prepare("UPDATE users SET personality_id = COALESCE(personality_id, 'romantic'), updated_at = ? WHERE telegram_id = ?")
        .bind(now(), userId).run();
    }
    const user = await getUser(env, userId);
    const name = (user && (user.preferred_name || user.first_name)) || "";
    let welcome = t(locale, "onboarding.welcome", { name: escapeHtml(name) });
    if (isAdmin(env, userId)) {
      welcome += "\n" + t(locale, "onboarding.welcome.admin");
    }
    await sendMessage(env, chatId, welcome, {
      parse_mode: "HTML",
      reply_markup: buildMainReplyKeyboard(locale)
    });
  }
}

export async function handleOnboardingMessage(env: NyraEnv, chatId: string | number, userId: string | number, text: string): Promise<boolean> {
  const state = await getOnboardingState(env, userId);
  if (!state) return false;

  if (state.step === "name") {
    const clean = text.trim();
    if (!clean || clean.length > MAX_NAME_LENGTH || clean.startsWith("/") || clean.indexOf("http") !== -1 || clean.indexOf("<") !== -1 || clean.indexOf("[") !== -1) {
      await sendTracked(env, chatId, state, userId, t(state.locale, "onboarding.name.invalid", { max: MAX_NAME_LENGTH }));
      return true;
    }
    state.name = clean;
    state.step = "personality";
    await setOnboardingState(env, userId, state);
    await env.DB.prepare("UPDATE users SET preferred_name = ?, updated_at = ? WHERE telegram_id = ?")
      .bind(clean, now(), userId).run();
    await promptPersonality(env, chatId, userId, state);
    return true;
  }

  if (state.step === "custom_intro" && state.awaitingIntro) {
    const clean = String(text || "").trim();
    if (!clean || clean.length > MAX_CUSTOM_INTRO) {
      await sendTracked(env, chatId, state, userId, t(state.locale, "onboarding.custom_intro.invalid"));
      return true;
    }
    await env.DB.prepare("UPDATE users SET custom_instructions = ?, updated_at = ? WHERE telegram_id = ?")
      .bind(clean.slice(0, MAX_CUSTOM_INTRO), now(), userId).run();
    state.awaitingIntro = false;
    state.step = "disclosure";
    await setOnboardingState(env, userId, state);
    await sendTracked(env, chatId, state, userId, t(state.locale, "onboarding.custom_intro.saved"));
    await promptDisclosure(env, chatId, userId, state);
    return true;
  }

  return false;
}

async function promptPersonality(env: NyraEnv, chatId, userId, state) {
  const locale = state.locale || "en-US";
  const buttons = PERSONALITIES.map(function (p) {
    return [{ text: t(locale, "onboarding.personality." + p + ".name"), callback_data: "onboard:personality:" + p }];
  });
  await sendTracked(env, chatId, state, userId, t(locale, "onboarding.personality.prompt"), {
    reply_markup: buildInlineKeyboard(buttons)
  });
}

async function promptCustomIntro(env: NyraEnv, chatId, userId, state) {
  const locale = state.locale || "en-US";
  const keyboard = buildInlineKeyboard([
    [{ text: t(locale, "onboarding.custom_intro.skip"), callback_data: "onboard:intro_skip:1" }],
    [{ text: t(locale, "onboarding.custom_intro.paste"), callback_data: "onboard:intro_paste:1" }],
    [{ text: t(locale, "onboarding.custom_intro.import"), callback_data: "onboard:intro_import:1" }]
  ]);
  await sendTracked(env, chatId, state, userId, t(locale, "onboarding.custom_intro.prompt"), {
    reply_markup: keyboard
  });
}

async function promptDisclosure(env: NyraEnv, chatId, userId, state) {
  const locale = state.locale || "en-US";
  // Configured state comes from the same D1 model registry as normal
  // conversations; the legacy AI_MODEL/AI_API_KEY pair is only a fallback
  // when the registry cannot resolve a model.
  let model = "";
  try {
    const resolved = await getAIConfigForUser(env, userId);
    model = resolved.config.label || resolved.config.model || "";
  } catch {
    model = typeof env.AI_MODEL === "string" ? env.AI_MODEL.trim() : "";
  }
  const configured = !!model;
  const text = locale.startsWith("fa")
    ? "پیش از شروع، این موارد را بدانید:\n\n"
      + "• مدل و کلید سرویس هوش مصنوعی توسط مدیر سامانه تنظیم می‌شود.\n"
      + "• کلید API برای کاربران یا مرورگر ارسال نمی‌شود.\n"
      + "• گفتگوها و حافظه در پایگاه دادهٔ Nyra ذخیره می‌شوند.\n"
      + "• سرویس هوش مصنوعی " + (configured ? "با مدل " + model + " پیکربندی شده است." : "هنوز توسط مدیر پیکربندی نشده است.")
    : "Before you continue:\n\n"
      + "• The AI model and API credential are configured by the operator.\n"
      + "• The API key is never sent to users or browser clients.\n"
      + "• Conversations and memory are stored in Nyra's database.\n"
      + "• The AI service " + (configured ? "is configured with " + model + "." : "has not been configured by the operator yet.");

  const keyboard = buildInlineKeyboard([[
    { text: t(locale, "onboarding.disclosure.continue"), callback_data: "onboard:accept:1" }
  ]]);
  await sendTracked(env, chatId, state, userId, text, { reply_markup: keyboard });
}
