/**
 * Чат-боты: события из очереди `messenger_inbox`. Не вошедшему — только вход
 * (`login.server.ts`). Вошедшему — сообщение в чат портала от его имени
 * (`chat_bot_post`, те же проверки, что у отправки на портале): ответ на
 * сообщение — в его чат, чат один — сразу в него, несколько — бот спрашивает
 * кнопками (сообщение ждёт в `chat_bot_pending`). В канал писать нельзя.
 * Правка и удаление (удаление — только MAX: Telegram о нём не сообщает) и
 * голос в опросе — тоже отсюда.
 */
import { randomUUID } from "node:crypto";

import { getSupabaseAdmin } from "@/integrations/supabase/client.server";
import { BotApiError } from "./api.server";
import {
  type InEvent,
  type InFile,
  LIMITS,
  TELEGRAM_DOWNLOAD_LIMIT,
  escapeHtml,
  extFor,
  parseCallback,
  parseCommand,
  parseMaxUpdate,
  parseTelegramUpdate,
  pollButtons,
  postErrorText,
  routeMessage,
  sendButton,
} from "./logic";
import {
  type Bot,
  LOGIN_BUTTONS,
  chatsOf,
  dropDialog,
  getDialog,
  helpText,
  loginByLink,
  onDialog,
  startEmail,
  startPassword,
} from "./login.server";

type Account = { id: string; external_chat_id: string; user_id: string; blocked_at: string | null };
/** Сообщение человека, готовое к отправке в чат (и ждущее выбора чата). */
type Pending = {
  text: string;
  files: InFile[];
  replyTo: string | null;
  messageId: string;
  /** Прочие сообщения того же альбома. */
  extra?: string[];
};
type MessageEvent = Extract<InEvent, { type: "message" }>;

const MAX_FILES = 10;
const admin = () => getSupabaseAdmin();

async function account(botId: string, extUser: string): Promise<Account | null> {
  const { data, error } = await admin()
    .from("messenger_accounts")
    .select("id, external_chat_id, user_id, blocked_at")
    .eq("bot_id", botId)
    .eq("external_user_id", extUser)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data as Account | null;
}

async function uploadFiles(api: Bot, chatId: string, files: InFile[]) {
  const attachments: Record<string, unknown>[] = [];
  const failed: string[] = files.slice(MAX_FILES).map((f) => `«${f.name}» — больше 10 файлов`);
  for (const f of files.slice(0, MAX_FILES)) {
    const max = api.messenger === "telegram" ? TELEGRAM_DOWNLOAD_LIMIT : LIMITS.max.upload;
    try {
      if ((f.size ?? 0) > max) throw new BotApiError("file_too_big", { permanent: true });
      const data = await api.download(f.ref, max);
      const path = `${chatId}/${randomUUID()}.${extFor(f.name, f.mime)}`;
      const { error } = await admin()
        .storage.from("chat-files")
        .upload(path, data, { contentType: f.mime, upsert: false });
      if (error) throw new Error(error.message);
      attachments.push({
        path,
        name: f.name,
        mime: f.mime,
        size: data.length,
        ...(f.width && f.height ? { width: f.width, height: f.height } : {}),
        ...(f.voice ? { voice: true, duration: Math.max(1, Math.round(f.duration ?? 1)) } : {}),
      });
    } catch (e) {
      console.error("[chat-bots] файл из мессенджера", (e as Error).message);
      failed.push(
        e instanceof BotApiError && /file_too_big|file is too big/i.test(e.message)
          ? `«${f.name}» больше ${max / 1024 / 1024} МБ — отправьте его через портал`
          : `«${f.name}» не удалось получить`,
      );
    }
  }
  return { attachments, failed };
}

/** Отправить в чат; true — сообщение ушло. */
async function post(api: Bot, acc: Account, chatId: string, p: Pending): Promise<boolean> {
  const chat = acc.external_chat_id;
  const { attachments, failed } = await uploadFiles(api, chatId, p.files);
  const lost = escapeHtml(failed.join("; "));
  if (!p.text.trim() && attachments.length === 0) {
    await api.sendText(chat, `Не отправлено: ${lost || "пустое сообщение"}.`, {
      replyTo: p.messageId,
    });
    return false;
  }
  const { error } = await admin().rpc("chat_bot_post", {
    p_account: acc.id,
    p_chat: chatId,
    p_text: p.text,
    p_attachments: attachments,
    p_reply_ext: p.replyTo,
    p_ext_message: p.messageId,
    p_extra: p.extra ?? [],
  });
  if (error) {
    // Файлы без сообщения уберёт суточная уборка хранилища.
    console.error("[chat-bots] сообщение в чат", error.message);
    await api.sendText(chat, escapeHtml(postErrorText(error.message)), { replyTo: p.messageId });
    return false;
  }
  if (failed.length)
    await api.sendText(chat, `Сообщение отправлено, но не все файлы: ${lost}.`, {
      replyTo: p.messageId,
    });
  return true;
}

async function onMessage(api: Bot, acc: Account, ev: MessageEvent, extra: string[]) {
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
    extra,
  };
  const chats = await chatsOf(acc.id);
  let replyChat: string | null = null;
  if (ev.replyTo) {
    const { data } = await admin().rpc("chat_bot_reply_chat", {
      p_account: acc.id,
      p_ext_message: ev.replyTo,
    });
    replyChat = typeof data === "string" ? data : null;
  }
  if (chats.length === 0 && api.forNotifications) {
    await api.sendText(
      ev.extChat,
      "Сюда приходят только уведомления — ответить можно в портале, по кнопке под сообщением.",
      { replyTo: ev.messageId },
    );
    return;
  }
  const route = routeMessage(chats, replyChat);
  if ("to" in route) {
    await post(api, acc, route.to, pending);
    return;
  }
  if ("stop" in route) {
    await api.sendText(ev.extChat, escapeHtml(route.stop), { replyTo: ev.messageId });
    return;
  }
  const { data, error } = await admin()
    .from("chat_bot_pending")
    .upsert(
      { account_id: acc.id, external_message_id: ev.messageId, payload: pending },
      { onConflict: "account_id,external_message_id" },
    )
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  const id = (data as { id: number }).id;
  await api.sendText(ev.extChat, "В какой чат отправить?", {
    replyTo: ev.messageId,
    buttons: route.ask.map((c) => [sendButton(id, c.chat_id, c.title)]),
  });
}

async function onCallback(
  api: Bot,
  acc: Account | null,
  ev: Extract<InEvent, { type: "callback" }>,
) {
  const data = parseCallback(ev.data);
  const answer = (text?: string) =>
    api.answerCallback(ev.callbackId, text?.slice(0, 190)).catch(() => undefined);
  if (data.kind === "login") {
    await answer();
    if (acc) await api.sendText(ev.extChat, "Вы уже вошли. Выйти — /logout");
    else if (data.method === "email") await startEmail(api, ev);
    else await startPassword(api, ev);
    return;
  }
  if (data.kind === "cancel") {
    await answer();
    await dropDialog(api.botId, ev.extUser);
    return;
  }
  if (!acc) {
    await answer("Сначала войдите: /start");
    return;
  }
  if (data.kind === "send") {
    const [{ data: row }, chats] = await Promise.all([
      admin()
        .from("chat_bot_pending")
        .select("payload")
        .eq("id", data.pendingId)
        .eq("account_id", acc.id)
        .maybeSingle(),
      chatsOf(acc.id),
    ]);
    const target = chats.find((c) => c.chat_id === data.chatId && c.writable);
    if (!row || !target) {
      await answer(row ? "Этот чат больше недоступен" : "Уже отправлено");
      return;
    }
    await answer(`Отправляю в «${target.title}»`);
    const sent = await post(api, acc, target.chat_id, (row as { payload: Pending }).payload);
    await admin().from("chat_bot_pending").delete().eq("id", data.pendingId);
    if (ev.messageId)
      await api
        .editText(
          ev.extChat,
          ev.messageId,
          sent ? `✓ Отправлено в «${escapeHtml(target.title)}»` : "Не отправлено",
          [],
        )
        .catch(() => undefined);
    return;
  }
  if (data.kind === "vote") {
    const { data: res, error } = await admin().rpc("chat_bot_vote", {
      p_account: acc.id,
      p_outbox: data.outboxId,
      p_index: data.index,
    });
    if (error) {
      await answer(error.message.includes("closed") ? "Опрос закрыт" : "Не получилось");
      return;
    }
    const r = res as {
      option: string;
      on: boolean;
      options: { text: string; count: number; mine: boolean }[];
    };
    await answer(r.on ? `Ваш голос: ${r.option}` : "Голос снят");
    if (ev.messageId)
      await api
        .editButtons(ev.extChat, ev.messageId, pollButtons(data.outboxId, r.options, false))
        .catch(() => undefined);
    return;
  }
  await answer();
}

/** Событие бота в общем виде. */
export function parseUpdate(messenger: Bot["messenger"], raw: unknown): InEvent {
  return messenger === "telegram" ? parseTelegramUpdate(raw) : parseMaxUpdate(raw);
}

/**
 * Разобрать событие. `album` — остальные сообщения того же альбома Telegram:
 * их фото и подписи уходят одним сообщением чата.
 */
export async function handleEvent(api: Bot, ev: InEvent, album: MessageEvent[] = []) {
  if (ev.type === "ignore") return;

  if (ev.type === "remove" || ev.type === "edit") {
    const acc = ev.extUser ? await account(api.botId, ev.extUser) : null;
    if (!acc) return;
    const { error } = await admin().rpc("chat_bot_change", {
      p_account: acc.id,
      p_ext_message: ev.messageId,
      p_text: ev.type === "edit" ? ev.text : null,
    });
    if (error) throw new Error(error.message);
    return;
  }

  const acc = await account(api.botId, ev.extUser);
  if (acc) {
    // Написал боту — значит, снова его слушает (и чат мог смениться).
    acc.external_chat_id = ev.extChat;
    await admin()
      .from("messenger_accounts")
      .update({
        external_chat_id: ev.extChat,
        blocked_at: null,
        last_seen_at: new Date().toISOString(),
      })
      .eq("id", acc.id);
  }

  if (ev.type === "start") {
    if (ev.payload && /^l[0-9a-f]{64}$/.test(ev.payload)) {
      if (await loginByLink(api, ev, ev.payload)) return;
      if (!acc) {
        await api.sendText(
          ev.extChat,
          "Ссылка устарела. Получите новую в портале или войдите здесь:",
          { buttons: LOGIN_BUTTONS },
        );
        return;
      }
    }
    if (acc) await api.sendText(ev.extChat, await helpText(api, acc.id));
    else
      await api.sendText(
        ev.extChat,
        "Здравствуйте! Это бот портала LadyFitPro — он только для сотрудников и собственников клубов.\n\nВойдите, чтобы бот узнал, кто вы:",
        { buttons: LOGIN_BUTTONS },
      );
    return;
  }

  if (ev.type === "callback") {
    await onCallback(api, acc, ev);
    return;
  }

  const cmd = album.length || ev.files.length ? null : parseCommand(ev.text);
  if (cmd === "cancel") {
    await dropDialog(api.botId, ev.extUser);
    await api.sendText(ev.extChat, acc ? "Хорошо." : "Вход отменён. Начать заново — /start");
    return;
  }
  if (!acc) {
    const d = cmd ? null : await getDialog(api.botId, ev.extUser);
    if (d) await onDialog(api, ev, d);
    else
      await api.sendText(ev.extChat, "Сначала войдите — так бот узнает, кто вы:", {
        buttons: LOGIN_BUTTONS,
      });
    return;
  }
  if (cmd === "logout") {
    await admin().from("messenger_accounts").delete().eq("id", acc.id);
    await api.sendText(
      ev.extChat,
      "Вы вышли: сообщения портала сюда больше не приходят. Войти снова — /start",
    );
    return;
  }
  if (cmd) {
    await api.sendText(ev.extChat, await helpText(api, acc.id));
    return;
  }
  await onMessage(
    api,
    acc,
    {
      ...ev,
      text: [ev.text, ...album.map((a) => a.text)].filter(Boolean).join("\n"),
      files: [...ev.files, ...album.flatMap((a) => a.files)],
    },
    album.map((a) => a.messageId),
  );
}
