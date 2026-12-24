/**
 * Чат-боты: вход человека портала в бота (аккаунт мессенджера ↔ человек, у
 * каждого бота — свой вход). Пока не вошёл, бот не присылает ничего. Способы:
 * - ссылка из портала (сведения группы или канала, настройки уведомлений):
 *   t.me/<бот>?start=<токен> — одно нажатие;
 * - почта портала → 6-значный код в письме (как вход в портал);
 * - логин и пароль Platrum (как на экране входа; Telegram сразу удаляет
 *   сообщение с паролем, MAX этого не умеет — бот просит удалить его).
 * Неверный код или пароль — не больше 5 попыток на вход, пароль — и общий
 * замок логина портала (`portal_login_failed`).
 */
import { createHash, randomInt } from "node:crypto";

import { getSupabaseAdmin } from "@/integrations/supabase/client.server";
import { isPlaceholderEmail } from "@/lib/access/logic";
import { sendMail } from "@/lib/mail";
import { verifyPassword } from "@/lib/password.server";
import { hasStaffRole } from "@/lib/roles";
import type { BotApi } from "./api.server";
import {
  type BotChat,
  type Button,
  type InEvent,
  escapeHtml,
  looksLikeEmail,
  parseCode,
} from "./logic";
import { MESSENGER_LABEL, type Messenger } from "./types";

/** Бот, которому написали: его API и строка в базе. */
export type Bot = BotApi & { botId: string; forNotifications: boolean };

type Dialog = {
  step: "email" | "code" | "login" | "password";
  email: string | null;
  user_id: string | null;
  code_hash: string | null;
  codes_sent: number;
  login: string | null;
  attempts: number;
  expires_at: string;
};

const MAX_ATTEMPTS = 5;
const MAX_CODES = 5;
/** Писем с кодом на одну почту в час — со всех ботов и аккаунтов вместе. */
const MAX_MAILS_PER_HOUR = 5;
const mails = new Map<string, number[]>();
function mailAllowed(email: string): boolean {
  const since = Date.now() - 3_600_000;
  for (const [key, times] of mails) if (times.every((t) => t < since)) mails.delete(key);
  const recent = (mails.get(email) ?? []).filter((t) => t >= since);
  if (recent.length >= MAX_MAILS_PER_HOUR) return false;
  mails.set(email, [...recent, Date.now()]);
  return true;
}

const admin = () => getSupabaseAdmin();
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

export const LOGIN_BUTTONS: Button[][] = [
  [{ text: "📧 Почта и код из письма", data: "login:email" }],
  [{ text: "🔑 Логин и пароль Platrum", data: "login:password" }],
];

async function userName(userId: string): Promise<string> {
  const { data } = await admin()
    .from("profiles")
    .select("full_name")
    .eq("id", userId)
    .maybeSingle();
  return (data as { full_name: string | null } | null)?.full_name || "сотрудник";
}

// ------------------------------------------------------------------ вход

export async function getDialog(botId: string, extUser: string): Promise<Dialog | null> {
  const { data } = await admin()
    .from("messenger_dialogs")
    .select("step, email, user_id, code_hash, codes_sent, login, attempts, expires_at")
    .eq("bot_id", botId)
    .eq("external_user_id", extUser)
    .maybeSingle();
  const d = data as Dialog | null;
  if (d && Date.parse(d.expires_at) < Date.now()) {
    await dropDialog(botId, extUser);
    return null;
  }
  return d;
}

async function saveDialog(api: Bot, extUser: string, extChat: string, patch: Partial<Dialog>) {
  const row = { external_chat_id: extChat, updated_at: new Date().toISOString(), ...patch };
  // Новый шаг — строка целиком (upsert), уточнение шага — обновление.
  const { error } = patch.step
    ? await admin()
        .from("messenger_dialogs")
        .upsert(
          { bot_id: api.botId, messenger: api.messenger, external_user_id: extUser, ...row },
          { onConflict: "bot_id,external_user_id" },
        )
    : await admin()
        .from("messenger_dialogs")
        .update(row)
        .eq("bot_id", api.botId)
        .eq("external_user_id", extUser);
  if (error) throw new Error(error.message);
}

export async function dropDialog(botId: string, extUser: string) {
  await admin()
    .from("messenger_dialogs")
    .delete()
    .eq("bot_id", botId)
    .eq("external_user_id", extUser);
}

type Ev = Extract<InEvent, { extUser: string; extChat: string; name: string }>;

async function link(api: Bot, ev: Ev, userId: string, via: "link" | "email" | "login") {
  const { error } = await admin().rpc("messenger_link_account", {
    p_bot: api.botId,
    p_user: userId,
    p_ext_user: ev.extUser,
    p_ext_chat: ev.extChat,
    p_username: ev.username,
    p_name: ev.name,
    p_via: via,
  });
  if (error) {
    if (error.message.includes("messenger_no_access")) {
      await api.sendText(ev.extChat, "Доступ к порталу закрыт — войти в бота нельзя.");
      return;
    }
    throw new Error(error.message);
  }
  await greet(api, ev.extChat, userId);
}

/** Вошёл: кто он и что сюда будет приходить. */
async function greet(api: Bot, chat: string, userId: string) {
  const { data } = await admin()
    .from("messenger_accounts")
    .select("id")
    .eq("bot_id", api.botId)
    .eq("user_id", userId)
    .maybeSingle();
  const acc = data as { id: string } | null;
  if (!acc) return;
  await api.sendText(
    chat,
    `Готово: вы вошли как <b>${escapeHtml(await userName(userId))}</b>.\n\n${await helpText(api, acc.id)}`,
  );
}

/** Вход по ссылке из портала; false — ссылка устарела или не из этого бота. */
export async function loginByLink(api: Bot, ev: Ev, token: string): Promise<boolean> {
  const { data, error } = await admin().rpc("messenger_link_consume", {
    p_bot: api.botId,
    p_token: token,
    p_ext_user: ev.extUser,
    p_ext_chat: ev.extChat,
    p_username: ev.username,
    p_name: ev.name,
  });
  if (error?.message.includes("messenger_no_access")) {
    await api.sendText(ev.extChat, "Доступ к порталу закрыт — войти в бота нельзя.");
    return true;
  }
  if (error) throw new Error(error.message);
  if (typeof data !== "string") return false;
  await dropDialog(api.botId, ev.extUser);
  await greet(api, ev.extChat, data);
  return true;
}

export async function chatsOf(accountId: string): Promise<BotChat[]> {
  const { data, error } = await admin().rpc("chat_bot_chats", { p_account: accountId });
  if (error) throw new Error(error.message);
  return (data ?? []) as BotChat[];
}

/** Что умеет бот для этого человека: его чаты, как отвечать, как выйти. */
export async function helpText(api: Bot, accountId: string): Promise<string> {
  const chats = await chatsOf(accountId);
  const writable = chats.filter((c) => c.writable);
  const lines: string[] = [];
  if (chats.length) {
    lines.push(
      "<b>Сюда приходят сообщения из портала:</b>",
      ...chats
        .slice(0, 30)
        .map((c) => `• ${escapeHtml(c.title)}${c.writable ? "" : " — только чтение"}`),
    );
    if (writable.length === 1)
      lines.push(
        "",
        `Напишите сюда — сообщение появится в чате «${escapeHtml(writable[0].title)}» от вашего имени.`,
      );
    else if (writable.length > 1)
      lines.push(
        "",
        "Чтобы ответить в нужный чат, ответьте на его сообщение (смахните его). Напишете просто так — бот спросит, в какой чат отправить.",
      );
  } else if (!api.forNotifications)
    lines.push(
      "Пока вас нет в чатах портала, подключённых к этому боту. Когда вас добавят, бот сообщит.",
    );
  if (api.forNotifications)
    lines.push(
      ...(lines.length ? [""] : []),
      `${chats.length ? "Ещё сюда" : "Сюда"} приходят ваши уведомления портала: задачи, встречи, упоминания. Что присылать — в портале: «Уведомления» → «Настройки».`,
    );
  lines.push("", "/help — эта подсказка", "/logout — выйти и ничего не получать");
  return lines.join("\n");
}

export async function startEmail(api: Bot, ev: Ev) {
  await saveDialog(api, ev.extUser, ev.extChat, {
    step: "email",
    email: null,
    user_id: null,
    code_hash: null,
    login: null,
    attempts: 0,
    expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
  });
  await api.sendText(ev.extChat, "Напишите почту, с которой входите в портал (почта Битрикс24).");
}

export async function startPassword(api: Bot, ev: Ev) {
  await saveDialog(api, ev.extUser, ev.extChat, {
    step: "login",
    login: null,
    attempts: 0,
    expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
  });
  await api.sendText(ev.extChat, "Напишите логин Platrum.");
}

async function findPortalUserByEmail(email: string): Promise<string | null> {
  if (isPlaceholderEmail(email)) return null;
  const pattern = email.replace(/[\\%_]/g, "\\$&");
  const { data } = await admin().from("profiles").select("id").ilike("email", pattern);
  for (const p of (data ?? []) as { id: string }[]) {
    if (await hasStaffRole(admin(), p.id)) return p.id;
  }
  return null;
}

async function sendCodeMail(email: string, code: string, messenger: Messenger) {
  const label = MESSENGER_LABEL[messenger];
  const html = `<div style="font-family:Arial,sans-serif;font-size:15px;color:#1a2027">
<p>Код для входа в бота портала LadyFitPro в ${label}:</p>
<p style="font-size:28px;font-weight:bold;letter-spacing:4px">${code}</p>
<p style="color:#6b7280">Код действует 30 минут. Если вы не входили в бота — просто удалите письмо.</p></div>`;
  return sendMail({ to: email, subject: `Код для входа в бота ${label}`, html });
}

export async function onDialog(
  api: Bot,
  ev: Extract<InEvent, { type: "message" }>,
  d: Dialog,
): Promise<void> {
  const chat = ev.extChat;
  const text = ev.text.trim();
  const m = api.messenger;
  if (d.step === "email") {
    if (!looksLikeEmail(text)) {
      await api.sendText(
        chat,
        "Это не похоже на почту. Напишите адрес вида name@example.ru или /cancel.",
      );
      return;
    }
    const email = text.toLowerCase();
    const userId = await findPortalUserByEmail(email);
    if (!userId) {
      await api.sendText(
        chat,
        "Такой почты нет среди людей портала. Проверьте адрес или войдите по логину Platrum.",
        {
          buttons: [[{ text: "🔑 Логин и пароль Platrum", data: "login:password" }]],
        },
      );
      return;
    }
    if (d.codes_sent >= MAX_CODES || !mailAllowed(email)) {
      await api.sendText(chat, "Слишком много писем с кодом. Попробуйте через полчаса.");
      return;
    }
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    const sent = await sendCodeMail(email, code, m);
    if (!sent.ok) {
      console.error("[messenger-bot] письмо с кодом", sent.error);
      await api.sendText(
        chat,
        "Не удалось отправить письмо. Попробуйте позже или войдите по логину Platrum.",
      );
      return;
    }
    await saveDialog(api, ev.extUser, chat, {
      step: "code",
      email,
      user_id: userId,
      code_hash: sha(`${userId}:${code}`),
      codes_sent: d.codes_sent + 1,
      attempts: 0,
    });
    await api.sendText(chat, `Отправили код на ${escapeHtml(email)}. Напишите его сюда (6 цифр).`);
    return;
  }
  if (d.step === "code") {
    const code = parseCode(text);
    if (looksLikeEmail(text)) return onDialog(api, ev, { ...d, step: "email" });
    if (!code || !d.user_id || sha(`${d.user_id}:${code}`) !== d.code_hash) {
      const attempts = d.attempts + 1;
      if (attempts >= MAX_ATTEMPTS) {
        await dropDialog(api.botId, ev.extUser);
        await api.sendText(chat, "Слишком много неверных кодов. Начните заново: /start");
        return;
      }
      await saveDialog(api, ev.extUser, chat, { attempts });
      await api.sendText(chat, "Код не подходит. Проверьте письмо и напишите 6 цифр.");
      return;
    }
    await link(api, ev, d.user_id, "email");
    return;
  }
  if (d.step === "login") {
    if (!text || text.length > 100) {
      await api.sendText(chat, "Напишите логин Platrum.");
      return;
    }
    await saveDialog(api, ev.extUser, chat, { step: "password", login: text });
    await api.sendText(
      chat,
      m === "telegram"
        ? "Теперь пароль. Сообщение с паролем бот сразу удалит из переписки."
        : "Теперь пароль. После входа удалите сообщение с паролем из переписки (MAX не даёт боту удалить его).",
    );
    return;
  }
  // password
  if (m === "telegram") await api.deleteMessage(chat, ev.messageId).catch(() => undefined);
  const pattern = (d.login ?? "").replace(/[\\%_]/g, "\\$&");
  const { data: rows } = await admin()
    .from("portal_logins")
    .select("user_id, password_hash, locked_until")
    .ilike("login", pattern)
    .limit(1);
  const row = rows?.[0] as
    | { user_id: string; password_hash: string; locked_until: string | null }
    | undefined;
  const fail = async (msg: string, step: "login" | "password") => {
    const attempts = d.attempts + 1;
    if (attempts >= MAX_ATTEMPTS) {
      await dropDialog(api.botId, ev.extUser);
      await api.sendText(chat, "Слишком много неудачных попыток. Начните заново: /start");
      return;
    }
    await saveDialog(api, ev.extUser, chat, {
      step,
      login: step === "password" ? d.login : null,
      attempts,
    });
    await api.sendText(chat, msg);
  };
  if (!row) return fail("Такой логин не найден. Напишите логин ещё раз.", "login");
  if (row.locked_until && Date.parse(row.locked_until) > Date.now()) {
    await dropDialog(api.botId, ev.extUser);
    await api.sendText(
      chat,
      "Вход по этому логину временно закрыт после неверных паролей. Попробуйте через 15 минут.",
    );
    return;
  }
  if (!(await verifyPassword(ev.text, row.password_hash))) {
    await admin().rpc("portal_login_failed", { p_user: row.user_id });
    return fail(
      "Пароль не подходит. Напишите пароль ещё раз или начните заново: /cancel",
      "password",
    );
  }
  if (!(await hasStaffRole(admin(), row.user_id))) {
    await dropDialog(api.botId, ev.extUser);
    await api.sendText(chat, "Доступ к порталу закрыт — войти в бота нельзя.");
    return;
  }
  await admin()
    .from("portal_logins")
    .update({ failed_count: 0, locked_until: null })
    .eq("user_id", row.user_id);
  await link(api, ev, row.user_id, "login");
}
