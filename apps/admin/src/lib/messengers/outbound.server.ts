/**
 * Чаты → чат-боты: очередь `chat_bot_outbox` (ставят триггеры базы).
 * Сообщение приходит с подписью, кто его написал (и в каком чате, если у
 * человека в этом боте их несколько); ответ — ответом на прежнее сообщение
 * бота или цитатой, файлы — файлами, опрос — кнопками. Правка и удаление на
 * портале правят и удаляют сообщение в мессенджере. Итог — `chat_bot_finish`
 * (связь сообщений, повторы с паузой, «бот остановлен»).
 */
import { getSupabaseAdmin } from "@/integrations/supabase/client.server";
import { type BotApi, BotApiError, type FileHandle, type OutFile } from "./api.server";
import {
  LIMITS,
  escapeHtml,
  formatSize,
  headerHtml,
  pollButtons,
  pollText,
  portalLink,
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
type OutMessage = {
  chat_id: string;
  seq: number;
  chat_title: string;
  channel: boolean;
  show_chat: boolean;
  author: string;
  text: string;
  attachments: OutAttachment[] | null;
  deleted: boolean;
  edited: boolean;
  forward: boolean;
  reply: { author: string; text: string; ext_id: string | null } | null;
  poll: {
    question: string;
    closed: boolean;
    options: { text: string; count: number }[];
  } | null;
};
export type OutItem = {
  id: number;
  action: "send" | "edit" | "delete" | "notice";
  payload: { text?: string };
  silent: boolean;
  account: { id: string; bot_id: string; chat: string };
  message: OutMessage | null;
  refs: Ref[];
};

function headBlock(m: OutMessage, nativeReply: boolean): string {
  return [
    headerHtml(m.author || "Сотрудник", m.show_chat || m.channel ? m.chat_title : null),
    m.forward ? "↪ <i>Пересланное сообщение</i>" : "",
    m.reply && !nativeReply ? replyQuoteHtml(m.reply) : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/** Текст сообщения частями с подписью в первой. */
function textParts(head: string, text: string, limit: number): string[] {
  const room = Math.max(200, limit - visibleLength(head) - 20);
  const parts = text.trim() ? splitText(text, room) : [];
  if (parts.length === 0) return [head];
  return parts.map((p, i) => (i === 0 ? `${head}\n${escapeHtml(p)}` : escapeHtml(p)));
}

async function download(path: string): Promise<Uint8Array> {
  const { data, error } = await getSupabaseAdmin().storage.from("chat-files").download(path);
  if (error || !data) throw new Error(`storage: ${error?.message ?? "нет файла"}`);
  return new Uint8Array(await data.arrayBuffer());
}

/**
 * Файл, уже загруженный этим ботом: сообщение группы уходит многим, байты —
 * один раз, остальным — ссылкой мессенджера. Первый грузит, прочие ждут его.
 */
const handles = new Map<string, Promise<FileHandle | null>>();
const MAX_HANDLES = 500;

async function sendAttachment(
  api: BotApi,
  item: OutItem,
  a: OutAttachment,
  caption: string,
  opts: { replyTo?: string | null; silent?: boolean },
): Promise<string> {
  const chat = item.account.chat;
  const kind = sendKind(api.messenger, { mime: a.mime, voice: a.voice, size: a.size });
  const key = `${item.account.bot_id}:${a.path}`;
  const known = await handles.get(key)?.catch(() => null);
  if (known) {
    try {
      return (await api.sendFile(chat, kind, known, caption, opts)).id;
    } catch (e) {
      if (!(e instanceof BotApiError && e.status === 400)) throw e;
      handles.delete(key);
    }
  }
  const sending = (async () => {
    const data = await download(a.path);
    if (data.length > LIMITS[api.messenger].upload)
      throw new BotApiError("file_too_big", { permanent: true });
    const file: OutFile = { data, name: a.name, mime: a.mime, duration: a.duration };
    return api.sendFile(chat, kind, file, caption, opts);
  })();
  const handle = sending.then((r) => r.handle);
  handle.catch(() => handles.delete(key));
  if (handles.size >= MAX_HANDLES) handles.delete(handles.keys().next().value as string);
  handles.set(key, handle);
  return (await sending).id;
}

async function sendMessage(api: BotApi, item: OutItem, m: OutMessage, refs: Ref[]) {
  const chat = item.account.chat;
  const limits = LIMITS[api.messenger];
  const replyTo = m.reply?.ext_id ?? null;
  const head = headBlock(m, !!replyTo);
  const files = (m.attachments ?? []).filter((a) => a && a.path);
  const { silent } = item;

  if (m.poll) {
    const id = await api.sendText(chat, `${head}\n${pollText(m.poll)}`, {
      replyTo,
      silent,
      buttons: pollButtons(item.id, m.poll.options, m.poll.closed),
    });
    refs.push({ ext_id: id, part: 0, kind: "text" });
    return;
  }

  const fullHtml = m.text.trim() ? `${head}\n${escapeHtml(m.text.trim())}` : head;
  const single = files.length === 1 && visibleLength(fullHtml) <= limits.caption;
  // Один звук на сообщение: части после первой — без звука.
  const opts = () => ({ replyTo: refs.length ? null : replyTo, silent: silent || refs.length > 0 });
  if (!single && (m.text.trim() || files.length === 0)) {
    for (const html of textParts(head, m.text, limits.text)) {
      const id = await api.sendText(chat, html, opts());
      refs.push({ ext_id: id, part: refs.length, kind: "text" });
    }
  }
  for (const a of files) {
    const caption = single ? fullHtml : refs.length === 0 ? head : "";
    try {
      if ((a.size ?? 0) > limits.upload) throw new BotApiError("file_too_big");
      const id = await sendAttachment(api, item, a, caption, opts());
      refs.push({ ext_id: id, part: refs.length, kind: caption ? "caption" : "media" });
    } catch (e) {
      const err = e instanceof BotApiError ? e : null;
      const tooBig = err?.message === "file_too_big" || err?.status === 413;
      // Мессенджер недоступен или бот остановлен — не беда файла: повторим всё.
      if (err && !tooBig && !err.permanent) throw err;
      if (!tooBig) console.error("[chat-bots] файл", a.path, (e as Error).message);
      const link = portalLink(process.env.ADMIN_APP_URL, `/chats/${m.chat_id}?m=${m.seq}`);
      const note = `📎 ${escapeHtml(a.name)}${a.size ? ` (${formatSize(a.size)})` : ""} — ${
        tooBig ? "файл слишком большой для мессенджера" : "файл не удалось передать"
      }${link ? ", откройте его в портале" : ""}`;
      const id = await api.sendText(chat, caption ? `${caption}\n${note}` : note, {
        ...opts(),
        buttons: link ? [[{ text: "Открыть в портале", url: link }]] : undefined,
      });
      refs.push({ ext_id: id, part: refs.length, kind: "text" });
    }
  }
}

async function editMessage(api: BotApi, item: OutItem, m: OutMessage) {
  const first = item.refs.find((r) => r.kind === "text" || r.kind === "caption");
  if (!first || m.deleted) return;
  if (m.poll) {
    await api.editText(
      item.account.chat,
      first.ext_id,
      `${headBlock(m, !!m.reply?.ext_id)}\n${pollText(m.poll)}`,
      pollButtons(item.id, m.poll.options, m.poll.closed),
    );
    return;
  }
  const caption = first.kind === "caption";
  const limit = LIMITS[api.messenger][caption ? "caption" : "text"];
  const parts = textParts(headBlock(m, !!m.reply?.ext_id), m.text, limit);
  const html = `${parts[0]}${parts.length > 1 ? "…" : ""}\n<i>изменено</i>`;
  if (caption) await api.editCaption(item.account.chat, first.ext_id, html);
  else await api.editText(item.account.chat, first.ext_id, html);
}

async function deleteMessage(api: BotApi, item: OutItem) {
  for (const r of item.refs) {
    try {
      await api.deleteMessage(item.account.chat, r.ext_id);
    } catch (e) {
      if (!(e instanceof BotApiError) || e.blocked || !e.permanent) throw e;
      // Старое (Telegram — 48 часов) не удалить: убираем хотя бы текст.
      const text = "<i>Сообщение удалено</i>";
      if (r.kind === "text")
        await api.editText(item.account.chat, r.ext_id, text).catch(() => undefined);
      else if (r.kind === "caption")
        await api.editCaption(item.account.chat, r.ext_id, text).catch(() => undefined);
    }
  }
}

/** Отправить одну строку очереди; ошибка сети или бота — вернуть её текстом. */
export async function processItem(api: BotApi | null, item: OutItem): Promise<string | null> {
  const refs: Ref[] = [];
  const finish = async (p: { ok: boolean; err?: BotApiError }) => {
    const { error } = await getSupabaseAdmin().rpc("chat_bot_finish", {
      p_id: item.id,
      p_ok: p.ok,
      p_error: p.err?.message ?? null,
      p_refs: refs,
      p_blocked: p.err?.blocked ?? false,
      p_permanent: p.err?.permanent ?? false,
      p_retry_after: p.err?.retryAfter ?? null,
    });
    if (error) console.error("[chat-bots] итог отправки", item.id, error.message);
  };
  if (!api) {
    await finish({ ok: false, err: new BotApiError("Бот выключен", { permanent: true }) });
    return null;
  }
  const m = item.message;
  try {
    if (item.action === "notice")
      await api.sendText(item.account.chat, escapeHtml(item.payload.text ?? ""), {
        silent: item.silent,
      });
    else if (item.action === "delete") await deleteMessage(api, item);
    else if (m && !m.deleted) {
      if (item.action === "send") await sendMessage(api, item, m, refs);
      else await editMessage(api, item, m);
    }
    await finish({ ok: true });
    return null;
  } catch (e) {
    const err = e instanceof BotApiError ? e : new BotApiError((e as Error).message);
    // Часть уже ушла — повтор задвоил бы её: засчитываем отправленное.
    if (refs.length > 0 && !err.blocked) {
      console.error("[chat-bots] отправлено не всё", item.id, err.message);
      await finish({ ok: true });
      return null;
    }
    await finish({ ok: false, err });
    return err.blocked || err.status === 400 || err.status === 429 ? null : err.message;
  }
}
