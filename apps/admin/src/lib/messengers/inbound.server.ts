/**
 * Бот уведомлений: события из очереди `messenger_inbox` — только вход
 * человека портала в бота (аккаунт мессенджера ↔ человек), три способа:
 * - ссылка из настроек портала («Уведомления» → «Настройки» →
 *   «Мессенджеры»): t.me/<бот>?start=<токен> — одно нажатие;
 * - почта портала → 6-значный код в письме (как вход в портал);
 * - логин и пароль Platrum (как на экране входа; Telegram сразу удаляет
 *   сообщение с паролем, MAX этого не умеет — бот просит удалить его).
 * Неверный код или пароль — не больше 5 попыток на вход, пароль — и общий
 * замок логина портала (`portal_login_failed`).
 *
 * Отвечать через бота нельзя (решение владельца 2026-12-17): на сообщение
 * бот напоминает, что ответить можно в портале.
 */
import { createHash, randomInt } from "node:crypto";

import { getSupabaseAdmin } from "@/integrations/supabase/client.server";
import { isPlaceholderEmail } from "@/lib/access/logic";
import { sendMail } from "@/lib/mail";
import { verifyPassword } from "@/lib/password.server";
import { hasStaffRole } from "@/lib/roles";
import type { BotApi } from "./api.server";
import {
  type Button,
  type InEvent,
  MESSENGER_LABEL,
  type Messenger,
  escapeHtml,
  looksLikeEmail,
  parseCallback,
  parseCode,
  parseCommand,
  parseMaxUpdate,
  parseTelegramUpdate,
  portalLink,
} from "./logic";

type Account = {
  id: string;
  messenger: Messenger;
  external_chat_id: string;
  user_id: string;
  blocked_at: string | null;
};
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

const admin = () => getSupabaseAdmin();
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

const LOGIN_BUTTONS: Button[][] = [
  [{ text: "📧 Почта и код из письма", data: "login:email" }],
  [{ text: "🔑 Логин и пароль Platrum", data: "login:password" }],
];

function helpText() {
  return [
    "<b>Бот уведомлений портала LadyFitPro</b>",
    "",
    "Сюда приходят копии уведомлений портала: новые сообщения в чатах, задачи, встречи и другое — как на почту.",
    "Ответить можно только в портале: кнопка «Открыть в портале» под уведомлением.",
    "Какие уведомления присылать сюда — «Уведомления» → «Настройки» в портале, колонка «Мессенджер».",
    "",
    "/logout — больше не присылать уведомления",
  ].join("\n");
}

function portalButtons(path = "/notifications/settings"): Button[][] {
  const url = portalLink(process.env.ADMIN_APP_URL, path);
  return url ? [[{ text: "Открыть в портале", url }]] : [];
}

async function account(messenger: Messenger, extUser: string): Promise<Account | null> {
  const { data, error } = await admin()
    .from("messenger_accounts")
    .select("id, messenger, external_chat_id, user_id, blocked_at")
    .eq("messenger", messenger)
    .eq("external_user_id", extUser)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data as Account | null;
}

async function userName(userId: string): Promise<string> {
  const { data } = await admin()
    .from("profiles")
    .select("full_name")
    .eq("id", userId)
    .maybeSingle();
  return (data as { full_name: string | null } | null)?.full_name || "сотрудник";
}

// ------------------------------------------------------------------ вход

async function getDialog(messenger: Messenger, extUser: string): Promise<Dialog | null> {
  const { data } = await admin()
    .from("messenger_dialogs")
    .select("step, email, user_id, code_hash, codes_sent, login, attempts, expires_at")
    .eq("messenger", messenger)
    .eq("external_user_id", extUser)
    .maybeSingle();
  const d = data as Dialog | null;
  if (d && Date.parse(d.expires_at) < Date.now()) {
    await dropDialog(messenger, extUser);
    return null;
  }
  return d;
}

async function saveDialog(
  messenger: Messenger,
  extUser: string,
  extChat: string,
  patch: Partial<Dialog>,
) {
  const row = { external_chat_id: extChat, updated_at: new Date().toISOString(), ...patch };
  // Новый шаг — строка целиком (upsert), уточнение шага — обновление.
  const { error } = patch.step
    ? await admin()
        .from("messenger_dialogs")
        .upsert(
          { messenger, external_user_id: extUser, ...row },
          { onConflict: "messenger,external_user_id" },
        )
    : await admin()
        .from("messenger_dialogs")
        .update(row)
        .eq("messenger", messenger)
        .eq("external_user_id", extUser);
  if (error) throw new Error(error.message);
}

async function dropDialog(messenger: Messenger, extUser: string) {
  await admin()
    .from("messenger_dialogs")
    .delete()
    .eq("messenger", messenger)
    .eq("external_user_id", extUser);
}

type Ev = Extract<InEvent, { extUser: string; extChat: string; name: string }>;

async function link(api: BotApi, ev: Ev, userId: string, via: "link" | "email" | "login") {
  const { error } = await admin().rpc("messenger_link_account", {
    p_messenger: api.messenger,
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
  await api.sendText(ev.extChat, linkedText(await userName(userId)), {
    buttons: portalButtons(),
  });
}

function linkedText(name: string) {
  return `Готово: вы вошли как <b>${escapeHtml(name)}</b>. Теперь сюда будут приходить копии уведомлений портала.\n\n${helpText()}`;
}

async function startEmail(api: BotApi, ev: Ev) {
  await saveDialog(api.messenger, ev.extUser, ev.extChat, {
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

async function startPassword(api: BotApi, ev: Ev) {
  await saveDialog(api.messenger, ev.extUser, ev.extChat, {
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

async function onDialog(
  api: BotApi,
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
    if (d.codes_sent >= MAX_CODES) {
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
    await saveDialog(m, ev.extUser, chat, {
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
        await dropDialog(m, ev.extUser);
        await api.sendText(chat, "Слишком много неверных кодов. Начните заново: /start");
        return;
      }
      await saveDialog(m, ev.extUser, chat, { attempts });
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
    await saveDialog(m, ev.extUser, chat, { step: "password", login: text });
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
  const fail = async (msg: string) => {
    const attempts = d.attempts + 1;
    if (attempts >= MAX_ATTEMPTS) {
      await dropDialog(m, ev.extUser);
      await api.sendText(chat, "Слишком много неудачных попыток. Начните заново: /start");
      return;
    }
    await saveDialog(m, ev.extUser, chat, { step: "login", login: null, attempts });
    await api.sendText(chat, `${msg} Напишите логин ещё раз.`);
  };
  if (!row) return fail("Такой логин не найден.");
  if (row.locked_until && Date.parse(row.locked_until) > Date.now()) {
    await dropDialog(m, ev.extUser);
    await api.sendText(
      chat,
      "Вход по этому логину временно закрыт после неверных паролей. Попробуйте через 15 минут.",
    );
    return;
  }
  if (!(await verifyPassword(ev.text, row.password_hash))) {
    await admin().rpc("portal_login_failed", { p_user: row.user_id });
    return fail("Пароль не подходит.");
  }
  if (!(await hasStaffRole(admin(), row.user_id))) {
    await dropDialog(m, ev.extUser);
    await api.sendText(chat, "Доступ к порталу закрыт — войти в бота нельзя.");
    return;
  }
  await admin()
    .from("portal_logins")
    .update({ failed_count: 0, locked_until: null })
    .eq("user_id", row.user_id);
  await link(api, ev, row.user_id, "login");
}

// ------------------------------------------------------------------ событие

export async function handleUpdate(api: BotApi, raw: unknown): Promise<void> {
  const ev = api.messenger === "telegram" ? parseTelegramUpdate(raw) : parseMaxUpdate(raw);
  if (ev.type === "ignore") return;
  const m = api.messenger;

  const acc = await account(m, ev.extUser);
  if (acc && (acc.external_chat_id !== ev.extChat || acc.blocked_at)) {
    // Написал боту — значит, снова его слушает (и чат мог смениться).
    await admin()
      .from("messenger_accounts")
      .update({ external_chat_id: ev.extChat, blocked_at: null })
      .eq("id", acc.id);
    acc.external_chat_id = ev.extChat;
  }

  if (ev.type === "start") {
    if (ev.payload && /^l[0-9a-f]{64}$/.test(ev.payload)) {
      const { data, error } = await admin().rpc("messenger_link_consume", {
        p_messenger: m,
        p_token: ev.payload,
        p_ext_user: ev.extUser,
        p_ext_chat: ev.extChat,
        p_username: ev.username,
        p_name: ev.name,
      });
      if (error?.message.includes("messenger_no_access")) {
        await api.sendText(ev.extChat, "Доступ к порталу закрыт — войти в бота нельзя.");
        return;
      }
      if (error) throw new Error(error.message);
      if (typeof data === "string") {
        await dropDialog(m, ev.extUser);
        await api.sendText(ev.extChat, linkedText(await userName(data)), {
          buttons: portalButtons(),
        });
        return;
      }
      await api.sendText(
        ev.extChat,
        "Ссылка устарела. Получите новую в портале или войдите здесь:",
        {
          buttons: LOGIN_BUTTONS,
        },
      );
      return;
    }
    if (acc) {
      await api.sendText(ev.extChat, helpText(), { buttons: portalButtons() });
      return;
    }
    await api.sendText(
      ev.extChat,
      "Здравствуйте! Это бот портала LadyFitPro: сюда приходят копии уведомлений портала.\n\nВойдите — так бот узнает, кто вы:",
      { buttons: LOGIN_BUTTONS },
    );
    return;
  }

  if (ev.type === "callback") {
    const data = parseCallback(ev.data);
    await api.answerCallback(ev.callbackId).catch(() => undefined);
    if (data.kind === "login") {
      if (data.method === "email") await startEmail(api, ev);
      else await startPassword(api, ev);
    } else if (data.kind === "cancel") {
      await dropDialog(m, ev.extUser);
    }
    return;
  }

  // Сообщение.
  const cmd = parseCommand(ev.text);
  if (cmd === "cancel") {
    await dropDialog(m, ev.extUser);
    await api.sendText(ev.extChat, acc ? "Хорошо." : "Вход отменён. Начать заново — /start");
    return;
  }
  if (cmd === "help") {
    await api.sendText(ev.extChat, helpText(), {
      buttons: acc ? portalButtons() : LOGIN_BUTTONS,
    });
    return;
  }
  if (!acc) {
    const d = await getDialog(m, ev.extUser);
    if (d && !cmd) {
      await onDialog(api, ev, d);
      return;
    }
    await api.sendText(ev.extChat, "Сначала войдите — так бот узнает, кто вы:", {
      buttons: LOGIN_BUTTONS,
    });
    return;
  }
  if (cmd === "logout") {
    await admin().from("messenger_accounts").delete().eq("id", acc.id);
    await api.sendText(
      ev.extChat,
      "Готово: уведомления портала сюда больше не приходят. Подключить снова — /start",
    );
    return;
  }
  await admin()
    .from("messenger_accounts")
    .update({ last_seen_at: new Date().toISOString() })
    .eq("id", acc.id);
  await api.sendText(
    ev.extChat,
    "Это бот уведомлений — ответить через него нельзя. Ответьте в портале:",
    { buttons: portalButtons("/chats") },
  );
}
