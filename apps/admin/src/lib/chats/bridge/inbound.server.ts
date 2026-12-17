/**
 * Мессенджеры → чаты: события ботов из очереди `chat_bridge_inbox`.
 *
 * Вход в бота (человек портала ↔ аккаунт мессенджера), три способа:
 * - ссылка из настроек портала («Уведомления» → «Настройки» →
 *   «Мессенджеры»): t.me/<бот>?start=<токен> — один нажим;
 * - почта портала → 6-значный код в письме (как вход в портал);
 * - логин и пароль Platrum (как на экране входа; Telegram сразу удаляет
 *   сообщение с паролем, MAX этого не умеет — бот просит удалить его).
 * Неверный код или пароль — не больше 5 попыток на вход, пароль — и общий
 * замок логина портала (`portal_login_failed`).
 *
 * Сообщение человека уходит в чат: ответ свайпом — в чат того сообщения,
 * иначе в выбранный (/chats), а если чат один — в него. Отправляет та же
 * `chat_send` от имени человека (`chat_bridge_post`).
 */
import { createHash, randomInt, randomUUID } from "node:crypto";

import { getSupabaseAdmin } from "@/integrations/supabase/client.server";
import { isPlaceholderEmail } from "@/lib/access/logic";
import { sendMail } from "@/lib/mail";
import { verifyPassword } from "@/lib/password.server";
import { hasStaffRole } from "@/lib/roles";
import { type BotApi, BridgeApiError } from "./api.server";
import { refreshPollButtons } from "./outbound.server";
import {
  type Button,
  type InEvent,
  type InFile,
  LIMITS,
  MESSENGER_LABEL,
  type Messenger,
  chatButton,
  escapeHtml,
  extFor,
  looksLikeEmail,
  parseCallback,
  parseCode,
  parseCommand,
  parseMaxUpdate,
  parseTelegramUpdate,
  postErrorText,
} from "./logic";

type Account = {
  id: string;
  messenger: Messenger;
  external_chat_id: string;
  user_id: string;
  current_chat_id: string | null;
  pending: Pending | null;
};
type Pending = { text: string; files: InFile[]; replyTo: string | null; messageId: string };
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
type BridgeChat = {
  chat_id: string;
  title: string;
  last_message_at: string | null;
  is_current: boolean;
};

const MAX_ATTEMPTS = 5;
const MAX_CODES = 5;

const admin = () => getSupabaseAdmin();
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

const LOGIN_BUTTONS: Button[][] = [
  [{ text: "📧 Почта и код из письма", data: "login:email" }],
  [{ text: "🔑 Логин и пароль Platrum", data: "login:password" }],
];

function helpText(messenger: Messenger) {
  return [
    "<b>Бот портала LadyFitPro</b>",
    "",
    "Сюда приходят сообщения из чатов портала, к которым подключён бот, — с подписью, кто и где написал.",
    "Ваш ответ уходит в чат портала от вашего имени. Чтобы ответить на конкретное сообщение, ответьте на него" +
      (messenger === "telegram" ? " (свайп влево)." : " (долгое нажатие → «Ответить»)."),
    "Можно отправлять текст, фото, видео, голосовые, файлы, геопозицию и контакты.",
    "",
    "/chats — выбрать чат, куда писать",
    "/logout — выйти",
  ].join("\n");
}

async function account(messenger: Messenger, extUser: string): Promise<Account | null> {
  const { data, error } = await admin()
    .from("chat_bridge_accounts")
    .select("id, messenger, external_chat_id, user_id, current_chat_id, pending")
    .eq("messenger", messenger)
    .eq("external_user_id", extUser)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data as Account | null;
}

async function chatsOf(acc: Account): Promise<BridgeChat[]> {
  const { data, error } = await admin().rpc("chat_bridge_chats", { p_account: acc.id });
  if (error) throw new Error(error.message);
  return (data ?? []) as BridgeChat[];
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
    .from("chat_bridge_dialogs")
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
        .from("chat_bridge_dialogs")
        .upsert(
          { messenger, external_user_id: extUser, ...row },
          { onConflict: "messenger,external_user_id" },
        )
    : await admin()
        .from("chat_bridge_dialogs")
        .update(row)
        .eq("messenger", messenger)
        .eq("external_user_id", extUser);
  if (error) throw new Error(error.message);
}

async function dropDialog(messenger: Messenger, extUser: string) {
  await admin()
    .from("chat_bridge_dialogs")
    .delete()
    .eq("messenger", messenger)
    .eq("external_user_id", extUser);
}

type Ev = Extract<InEvent, { extUser: string; extChat: string; name: string }>;

async function link(api: BotApi, ev: Ev, userId: string, via: "link" | "email" | "login") {
  const { error } = await admin().rpc("chat_bridge_link_account", {
    p_messenger: api.messenger,
    p_user: userId,
    p_ext_user: ev.extUser,
    p_ext_chat: ev.extChat,
    p_username: ev.username,
    p_name: ev.name,
    p_via: via,
  });
  if (error) {
    if (error.message.includes("chat_bridge_no_access")) {
      await api.sendText(ev.extChat, "Доступ к порталу закрыт — войти в бота нельзя.");
      return;
    }
    throw new Error(error.message);
  }
  const acc = await account(api.messenger, ev.extUser);
  await api.sendText(
    ev.extChat,
    `Готово: вы вошли как <b>${escapeHtml(await userName(userId))}</b>. Теперь сообщения из чатов портала с ботом будут приходить сюда.`,
  );
  if (acc) await showChats(api, acc, false);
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
      console.error("[chat-bridge] письмо с кодом", sent.error);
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

// ------------------------------------------------------------------ чаты

async function showChats(api: BotApi, acc: Account, verbose = true) {
  const chats = await chatsOf(acc);
  if (chats.length === 0) {
    await api.sendText(
      acc.external_chat_id,
      "Пока нет чатов портала с ботом, где вы участник. Когда вас добавят в такой чат, бот сообщит.",
    );
    return;
  }
  if (chats.length === 1) {
    if (verbose)
      await api.sendText(
        acc.external_chat_id,
        `Ваши сообщения уходят в чат «${escapeHtml(chats[0].title)}».`,
      );
    return;
  }
  const current = chats.find((c) => c.is_current);
  await api.sendText(
    acc.external_chat_id,
    current
      ? `Сейчас сообщения уходят в «${escapeHtml(current.title)}». Выберите другой чат:`
      : "Выберите чат, куда писать. Ответ на сообщение (свайпом) уходит в его чат сам.",
    { buttons: chats.slice(0, 20).map((c) => [chatButton(c.chat_id, c.title, c.is_current)]) },
  );
}

async function uploadFiles(api: BotApi, chatId: string, files: InFile[]) {
  const out: Record<string, unknown>[] = [];
  const failed: string[] = [];
  for (const f of files.slice(0, 10)) {
    try {
      const data = await api.download(f.ref, LIMITS[api.messenger].upload);
      const path = `${chatId}/${randomUUID()}.${extFor(f.name, f.mime)}`;
      const { error } = await admin()
        .storage.from("chat-files")
        .upload(path, data, { contentType: f.mime, upsert: false });
      if (error) throw new Error(error.message);
      out.push({
        path,
        name: f.name,
        mime: f.mime,
        size: data.length,
        ...(f.width && f.height ? { width: f.width, height: f.height } : {}),
        ...(f.voice ? { voice: true, duration: Math.max(1, Math.round(f.duration ?? 1)) } : {}),
      });
    } catch (e) {
      console.error("[chat-bridge] файл из мессенджера", (e as Error).message);
      failed.push(
        e instanceof BridgeApiError && e.message === "file_too_big"
          ? `«${f.name}» больше ${api.messenger === "telegram" ? "20" : "50"} МБ — отправьте его через портал`
          : `«${f.name}» не удалось получить`,
      );
    }
  }
  return { attachments: out, failed };
}

async function post(api: BotApi, acc: Account, chatId: string, p: Pending) {
  const { attachments, failed } = await uploadFiles(api, chatId, p.files);
  if (!p.text.trim() && attachments.length === 0) {
    if (failed.length)
      await api.sendText(acc.external_chat_id, `Не отправлено: ${escapeHtml(failed.join("; "))}.`);
    return;
  }
  const { error } = await admin().rpc("chat_bridge_post", {
    p_account: acc.id,
    p_chat: chatId,
    p_text: p.text,
    p_attachments: attachments,
    p_reply_ext: p.replyTo,
    p_ext_message: p.messageId,
  });
  if (error) {
    await api.sendText(acc.external_chat_id, escapeHtml(postErrorText(error.message)), {
      replyTo: p.messageId,
    });
    return;
  }
  if (failed.length)
    await api.sendText(
      acc.external_chat_id,
      `Сообщение отправлено, но не все файлы: ${escapeHtml(failed.join("; "))}.`,
    );
}

async function onMessage(api: BotApi, acc: Account, ev: Extract<InEvent, { type: "message" }>) {
  if (ev.unsupported) {
    await api.sendText(
      ev.extChat,
      "Такой тип сообщения бот не передаёт. Отправьте текст, фото, видео, файл или голосовое.",
    );
    return;
  }
  const pending: Pending = {
    text: ev.text,
    files: ev.files,
    replyTo: ev.replyTo,
    messageId: ev.messageId,
  };
  const chats = await chatsOf(acc);
  let chatId: string | null = null;
  if (ev.replyTo) {
    const { data } = await admin().rpc("chat_bridge_reply_chat", {
      p_account: acc.id,
      p_ext_message: ev.replyTo,
    });
    if (typeof data === "string" && chats.some((c) => c.chat_id === data)) chatId = data;
  }
  if (!chatId && acc.current_chat_id && chats.some((c) => c.chat_id === acc.current_chat_id))
    chatId = acc.current_chat_id;
  if (!chatId && chats.length === 1) chatId = chats[0].chat_id;
  if (!chatId) {
    if (chats.length === 0) {
      await api.sendText(
        ev.extChat,
        "Пока нет чатов портала с ботом, где вы участник — сообщение некуда отправить.",
      );
      return;
    }
    await admin().from("chat_bridge_accounts").update({ pending }).eq("id", acc.id);
    await api.sendText(ev.extChat, "В какой чат отправить сообщение?", {
      replyTo: ev.messageId,
      buttons: chats.slice(0, 20).map((c) => [chatButton(c.chat_id, c.title, false)]),
    });
    return;
  }
  await post(api, acc, chatId, pending);
}

// ------------------------------------------------------------------ событие

export async function handleUpdate(api: BotApi, raw: unknown): Promise<void> {
  const ev = api.messenger === "telegram" ? parseTelegramUpdate(raw) : parseMaxUpdate(raw);
  if (ev.type === "ignore") return;
  const m = api.messenger;

  if (ev.type === "remove") {
    if (!ev.extUser) return;
    const acc = await account(m, ev.extUser);
    if (acc)
      await admin().rpc("chat_bridge_delete_in", {
        p_account: acc.id,
        p_ext_message: ev.messageId,
      });
    return;
  }

  const acc = await account(m, ev.extUser);
  if (acc && acc.external_chat_id !== ev.extChat) {
    await admin()
      .from("chat_bridge_accounts")
      .update({ external_chat_id: ev.extChat })
      .eq("id", acc.id);
    acc.external_chat_id = ev.extChat;
  }

  if (ev.type === "start") {
    if (ev.payload && /^l[0-9a-f]{64}$/.test(ev.payload)) {
      const { data, error } = await admin().rpc("chat_bridge_link_consume", {
        p_messenger: m,
        p_token: ev.payload,
        p_ext_user: ev.extUser,
        p_ext_chat: ev.extChat,
        p_username: ev.username,
        p_name: ev.name,
      });
      if (error?.message.includes("chat_bridge_no_access")) {
        await api.sendText(ev.extChat, "Доступ к порталу закрыт — войти в бота нельзя.");
        return;
      }
      if (error) throw new Error(error.message);
      if (typeof data === "string") {
        await dropDialog(m, ev.extUser);
        const linked = await account(m, ev.extUser);
        await api.sendText(
          ev.extChat,
          `Готово: вы вошли как <b>${escapeHtml(await userName(data))}</b>.\n\n${helpText(m)}`,
        );
        if (linked) await showChats(api, linked, false);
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
      await api.sendText(ev.extChat, helpText(m));
      await showChats(api, acc, true);
      return;
    }
    await api.sendText(
      ev.extChat,
      "Здравствуйте! Это бот портала LadyFitPro: через него приходят сообщения из чатов портала и уходят ваши ответы.\n\nВойдите — так бот узнает, кто вы:",
      { buttons: LOGIN_BUTTONS },
    );
    return;
  }

  if (ev.type === "callback") {
    const data = parseCallback(ev.data);
    if (data.kind === "login") {
      await api.answerCallback(ev.callbackId).catch(() => undefined);
      if (data.method === "email") await startEmail(api, ev);
      else await startPassword(api, ev);
      return;
    }
    if (data.kind === "cancel") {
      await api.answerCallback(ev.callbackId).catch(() => undefined);
      await dropDialog(m, ev.extUser);
      return;
    }
    if (!acc) {
      await api.answerCallback(ev.callbackId, "Сначала войдите: /start").catch(() => undefined);
      return;
    }
    if (data.kind === "chat") {
      const chats = await chatsOf(acc);
      const target = chats.find((c) => c.chat_id === data.chatId);
      if (!target) {
        await api
          .answerCallback(ev.callbackId, "Этот чат больше недоступен")
          .catch(() => undefined);
        return;
      }
      await api.answerCallback(ev.callbackId, `Пишу в «${target.title}»`).catch(() => undefined);
      await admin()
        .from("chat_bridge_accounts")
        .update({ current_chat_id: target.chat_id, pending: null })
        .eq("id", acc.id);
      if (acc.pending) await post(api, acc, target.chat_id, acc.pending);
      else
        await api.sendText(
          ev.extChat,
          `Теперь ваши сообщения уходят в «${escapeHtml(target.title)}». Сменить — /chats`,
        );
      return;
    }
    if (data.kind === "vote") {
      const { data: res, error } = await admin().rpc("chat_bridge_vote", {
        p_account: acc.id,
        p_outbox: data.outboxId,
        p_index: data.index,
      });
      if (error) {
        await api
          .answerCallback(
            ev.callbackId,
            error.message.includes("closed") ? "Опрос закрыт" : "Не получилось",
          )
          .catch(() => undefined);
        return;
      }
      const r = res as { option: string; on: boolean };
      await api
        .answerCallback(ev.callbackId, r.on ? `Ваш голос: ${r.option}` : "Голос снят")
        .catch(() => undefined);
      if (ev.messageId)
        await refreshPollButtons(api, ev.extChat, ev.messageId, data.outboxId, acc.user_id).catch(
          () => undefined,
        );
      return;
    }
    await api.answerCallback(ev.callbackId).catch(() => undefined);
    return;
  }

  if (ev.type === "edit") {
    if (acc)
      await admin().rpc("chat_bridge_edit_in", {
        p_account: acc.id,
        p_ext_message: ev.messageId,
        p_text: ev.text,
      });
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
    await api.sendText(ev.extChat, helpText(m), acc ? {} : { buttons: LOGIN_BUTTONS });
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
    await admin().from("chat_bridge_accounts").delete().eq("id", acc.id);
    await api.sendText(
      ev.extChat,
      "Вы вышли. Сообщения из портала сюда больше не приходят. Войти снова — /start",
    );
    return;
  }
  if (cmd === "chats") {
    await showChats(api, acc, true);
    return;
  }
  await admin()
    .from("chat_bridge_accounts")
    .update({ last_seen_at: new Date().toISOString() })
    .eq("id", acc.id);
  await onMessage(api, acc, ev);
}
