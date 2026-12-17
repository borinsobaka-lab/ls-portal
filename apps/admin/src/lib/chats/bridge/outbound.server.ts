/**
 * Чаты → мессенджеры: очередь `chat_bridge_outbox` (ставят триггеры базы).
 * Сообщение уходит личным сообщением бота с подписью «<b>Кто</b> · Где»;
 * ответ — ответом на прежнее сообщение бота (или цитатой), файлы — файлами,
 * опрос — кнопками. Правка и удаление в портале правят и удаляют сообщения в
 * мессенджере. Итог — `chat_bridge_finish` (связь сообщений для ответов
 * свайпом, повторы с паузой, «бот остановлен»).
 */
import { getSupabaseAdmin } from "@/integrations/supabase/client.server";
import {
  type BotApi,
  BridgeApiError,
  apiFromRow,
  loadBots,
  markBot,
  type BotRow,
} from "./api.server";
import {
  type Button,
  LIMITS,
  type Messenger,
  escapeHtml,
  formatSize,
  headerHtml,
  pollButtons,
  pollText,
  replyQuoteHtml,
  sendKind,
  splitText,
  visibleLength,
} from "./logic";

type OutAttachment = {
  path: string;
  name: string;
  mime: string;
  size?: number;
  voice?: boolean;
  duration?: number;
};
type Ref = { ext_id: string; part: number; kind: "text" | "caption" | "media" };
type OutItem = {
  id: number;
  action: "send" | "edit" | "delete" | "notice";
  payload: { text?: string };
  attempts: number;
  account: { id: string; messenger: Messenger; chat: string; user_id: string };
  message: {
    id: string;
    chat_id: string;
    seq: number;
    chat_title: string;
    author: string;
    text: string;
    attachments: OutAttachment[] | null;
    deleted: boolean;
    forward: boolean;
    reply: { author: string; text: string; ext_id: string | null } | null;
    poll: {
      question: string;
      multiple: boolean;
      closed: boolean;
      options: { text: string; count: number }[];
    } | null;
  } | null;
  refs: Ref[];
};

const portalChatUrl = (chatId: string, seq?: number) => {
  const base = (process.env.ADMIN_APP_URL ?? "").replace(/\/+$/, "");
  return base ? `${base}/chats/${chatId}${seq ? `?m=${seq}` : ""}` : null;
};

function headBlock(m: NonNullable<OutItem["message"]>, nativeReply: boolean): string {
  return [
    headerHtml(m.author || "Сотрудник", m.chat_title),
    m.forward ? "↪ <i>Пересланное сообщение</i>" : "",
    m.reply && !nativeReply ? replyQuoteHtml(m.reply) : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/** Текст сообщения частями с подписью в первой. */
function textParts(head: string, text: string, limit: number): string[] {
  const room = Math.max(200, limit - visibleLength(head) - 2);
  const parts = text.trim() ? splitText(text, room) : [];
  if (parts.length === 0) return [head];
  return parts.map((p, i) => (i === 0 ? `${head}\n${escapeHtml(p)}` : escapeHtml(p)));
}

async function download(path: string): Promise<Uint8Array> {
  const { data, error } = await getSupabaseAdmin().storage.from("chat-files").download(path);
  if (error || !data) throw new Error(`storage: ${error?.message ?? "нет файла"}`);
  return new Uint8Array(await data.arrayBuffer());
}

async function sendMessage(api: BotApi, item: OutItem, refs: Ref[]) {
  const m = item.message!;
  const chat = item.account.chat;
  const limits = LIMITS[api.messenger];
  const replyTo = m.reply?.ext_id ?? null;
  const head = headBlock(m, !!replyTo);
  const files = (m.attachments ?? []).filter((a) => a && a.path);

  if (m.poll) {
    const html = `${head}\n${pollText(m.poll)}`;
    const id = await api.sendText(chat, html, {
      replyTo,
      buttons: pollButtons(item.id, m.poll.options, m.poll.closed),
    });
    refs.push({ ext_id: id, part: 0, kind: "text" });
    return;
  }

  const fullHtml = m.text.trim() ? `${head}\n${escapeHtml(m.text.trim())}` : head;
  const single = files.length === 1 && visibleLength(fullHtml) <= limits.caption;
  let part = 0;
  let captionLeft = "";
  if (!single) {
    if (m.text.trim() || files.length === 0) {
      for (const html of textParts(head, m.text, limits.text)) {
        const id = await api.sendText(chat, html, part === 0 ? { replyTo } : {});
        refs.push({ ext_id: id, part: part++, kind: "text" });
      }
    } else captionLeft = head;
  }
  for (const [i, a] of files.entries()) {
    const caption = single ? fullHtml : i === 0 ? captionLeft : "";
    const tooBig = (a.size ?? 0) > limits.upload;
    let data: Uint8Array | null = null;
    if (!tooBig) {
      try {
        data = await download(a.path);
      } catch (e) {
        console.error("[chat-bridge] файл", a.path, (e as Error).message);
      }
    }
    if (!data || data.length > limits.upload) {
      const link = portalChatUrl(m.chat_id, m.seq);
      const note = `📎 ${escapeHtml(a.name)}${a.size ? ` (${formatSize(a.size)})` : ""} — ${
        data || tooBig ? "файл слишком большой для мессенджера" : "файл не удалось передать"
      }${link ? `, откройте его в портале` : ""}`;
      const id = await api.sendText(chat, caption ? `${caption}\n${note}` : note, {
        buttons: link ? [[{ text: "Открыть в портале", url: link }]] : undefined,
        replyTo: part === 0 ? replyTo : null,
      });
      refs.push({ ext_id: id, part: part++, kind: caption ? "caption" : "text" });
      continue;
    }
    const id = await api.sendFile(
      chat,
      sendKind(api.messenger, { mime: a.mime, voice: a.voice, size: a.size ?? data.length }),
      { data, name: a.name, mime: a.mime, duration: a.duration },
      caption,
      part === 0 ? { replyTo } : {},
    );
    refs.push({ ext_id: id, part: part++, kind: caption ? "caption" : "media" });
  }
}

async function editMessage(api: BotApi, item: OutItem) {
  const m = item.message!;
  const first = item.refs.find((r) => r.kind === "text" || r.kind === "caption");
  if (!first || m.deleted) return;
  const head = headBlock(m, !!m.reply?.ext_id);
  const limit =
    first.kind === "caption" ? LIMITS[api.messenger].caption : LIMITS[api.messenger].text;
  let html = textParts(head, m.text, limit)[0];
  if (!html.includes("✏️")) html = `${html}\n<i>✏️ изменено</i>`;
  if (first.kind === "caption") await api.editCaption(item.account.chat, first.ext_id, html);
  else await api.editText(item.account.chat, first.ext_id, html);
}

async function deleteMessage(api: BotApi, item: OutItem) {
  for (const r of item.refs) {
    try {
      await api.deleteMessage(item.account.chat, r.ext_id);
    } catch (e) {
      // Старое (Telegram — 48 часов) не удалить: помечаем текст.
      if (r.kind === "text" && e instanceof BridgeApiError && !e.blocked) {
        await api
          .editText(item.account.chat, r.ext_id, "<i>🗑 Сообщение удалено</i>")
          .catch(() => undefined);
      } else if (!(e instanceof BridgeApiError) || e.blocked) throw e;
    }
  }
}

async function finish(
  id: number,
  ok: boolean,
  error: string | null,
  refs: Ref[] = [],
  permanent = false,
) {
  const { error: e } = await getSupabaseAdmin().rpc("chat_bridge_finish", {
    p_id: id,
    p_ok: ok,
    p_error: error,
    p_refs: refs,
    p_permanent: permanent,
  });
  if (e) console.error("[chat-bridge] итог отправки", id, e.message);
}

async function processItem(api: BotApi, item: OutItem) {
  const refs: Ref[] = [];
  try {
    if (item.action === "notice") {
      await api.sendText(item.account.chat, escapeHtml(item.payload.text ?? ""));
    } else if (!item.message) {
      // Сообщение удалено из базы — нечего делать.
    } else if (item.action === "send") {
      if (!item.message.deleted) await sendMessage(api, item, refs);
    } else if (item.action === "edit") {
      await editMessage(api, item);
    } else if (item.action === "delete") {
      await deleteMessage(api, item);
    }
    await finish(item.id, true, null, refs);
  } catch (e) {
    const err = e instanceof BridgeApiError ? e : new BridgeApiError((e as Error).message);
    // Часть уже ушла — повтор задвоил бы её: засчитываем отправленное.
    if (refs.length > 0 && !err.blocked) {
      console.error("[chat-bridge] отправлено не всё", item.id, err.message);
      await finish(item.id, true, null, refs);
      return;
    }
    await finish(
      item.id,
      false,
      err.blocked ? "blocked" : err.message,
      [],
      err.blocked || err.permanent,
    );
    if (!err.blocked && !err.permanent) throw err;
  }
}

/** Один проход очереди: до 20 отправок по порядку. */
export async function runOutbox(bots: BotRow[]): Promise<number> {
  const { data, error } = await getSupabaseAdmin().rpc("chat_bridge_claim", { p_limit: 20 });
  if (error) throw new Error(error.message);
  const items = (data ?? []) as OutItem[];
  if (items.length === 0) return 0;
  const apis = new Map<Messenger, BotApi | null>();
  for (const item of items) {
    const messenger = item.account.messenger;
    if (!apis.has(messenger)) {
      const row = bots.find((b) => b.messenger === messenger && b.enabled && b.token_cipher);
      apis.set(messenger, row ? apiFromRow(row) : null);
    }
    const api = apis.get(messenger);
    if (!api) {
      await finish(item.id, false, "chat_bridge_off", [], true);
      continue;
    }
    try {
      await processItem(api, item);
    } catch (e) {
      // Сеть или мессенджер недоступен — запишем на странице «Мессенджеры».
      await markBot(messenger, (e as Error).message);
    }
  }
  return items.length;
}

/** Опрос после голоса — кнопки с новыми числами и отметкой своего выбора. */
export async function refreshPollButtons(
  api: BotApi,
  chat: string,
  extMessageId: string,
  outboxId: number,
  userId: string,
): Promise<void> {
  const admin = getSupabaseAdmin();
  const { data: o } = await admin
    .from("chat_bridge_outbox")
    .select("message_id")
    .eq("id", outboxId)
    .maybeSingle();
  const messageId = (o as { message_id: string | null } | null)?.message_id;
  if (!messageId) return;
  const [{ data: poll }, { data: votes }] = await Promise.all([
    admin.from("chat_polls").select("options, closed_at").eq("message_id", messageId).maybeSingle(),
    admin.from("chat_poll_votes").select("option_id, user_id").eq("message_id", messageId),
  ]);
  const p = poll as { options: { id: string; text: string }[]; closed_at: string | null } | null;
  if (!p) return;
  const vs = (votes ?? []) as { option_id: string; user_id: string }[];
  const buttons: Button[][] = pollButtons(
    outboxId,
    p.options.map((opt) => ({
      text: opt.text,
      count: vs.filter((v) => v.option_id === opt.id).length,
      mine: vs.some((v) => v.option_id === opt.id && v.user_id === userId),
    })),
    !!p.closed_at,
  );
  await api.editButtons(chat, extMessageId, buttons);
}

export { loadBots };
