/**
 * Чат-боты Telegram и MAX (db/migrations/2026-12-25_chat_bots.sql) — логика
 * без сети и базы: разбор событий ботов в общий вид, подпись «кто · где»,
 * разбиение длинного текста, вид файла для отправки, текст личного
 * уведомления, кнопки, команды и шаги входа. Тесты — logic.test.ts.
 */
import { notifSection } from "@/lib/notifications/present";
import type { Messenger } from "./types";

/** Пределы мессенджеров: текст сообщения, подпись к файлу, файл боту. */
export const LIMITS: Record<Messenger, { text: number; caption: number; upload: number }> = {
  telegram: { text: 4096, caption: 1024, upload: 50 * 1024 * 1024 },
  max: { text: 4000, caption: 4000, upload: 50 * 1024 * 1024 },
};
/** Telegram отдаёт боту файлы до 20 МБ (getFile). */
export const TELEGRAM_DOWNLOAD_LIMIT = 20 * 1024 * 1024;

// ---------------------------------------------------------------- входящее

/** Файл из мессенджера: `ref` — file_id Telegram или адрес MAX. */
export type InFile = {
  ref: string;
  name: string;
  mime: string;
  size?: number;
  voice?: boolean;
  duration?: number;
  width?: number;
  height?: number;
};

export type InUser = { extUser: string; extChat: string; name: string; username: string | null };

export type InEvent =
  | (InUser & {
      type: "message";
      messageId: string;
      text: string;
      files: InFile[];
      replyTo: string | null;
      /** Альбом Telegram: его фото приходят отдельными сообщениями. */
      album?: string;
      /** Тип, который бот не передаёт (игра, история…) — человеку объяснить. */
      unsupported?: boolean;
    })
  | (InUser & { type: "start"; payload: string | null })
  | (InUser & { type: "edit"; messageId: string; text: string })
  | { type: "remove"; extChat: string; extUser: string | null; messageId: string }
  | (InUser & { type: "callback"; callbackId: string; data: string; messageId: string | null })
  | { type: "ignore" };

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" ? (v as Obj) : {});
const str = (v: unknown): string =>
  typeof v === "string" ? v : typeof v === "number" ? String(v) : "";
const num = (v: unknown): number | undefined =>
  typeof v === "number" && isFinite(v) ? v : undefined;

/** Имя файла без опасных символов, не длиннее 120. */
export function safeFileName(name: string, fallback: string): string {
  const clean = Array.from(name)
    .filter((c) => c.charCodeAt(0) >= 32)
    .join("")
    .replace(/[\\/:*?"<>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return (clean || fallback).slice(-120);
}

const EXT_MIME: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  heic: "image/heic",
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  mp3: "audio/mpeg",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  m4a: "audio/mp4",
  wav: "audio/wav",
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  txt: "text/plain",
  csv: "text/csv",
  zip: "application/zip",
};

export function mimeFromName(name: string): string {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  return EXT_MIME[ext] ?? "application/octet-stream";
}

export function extFor(name: string, mime: string): string {
  const fromName = name.toLowerCase().match(/\.([a-z0-9]{1,8})$/)?.[1];
  if (fromName) return fromName;
  const found = Object.entries(EXT_MIME).find(([, m]) => m === mime.split(";")[0]);
  return found?.[0] ?? "bin";
}

const mapsLink = (lat: number, lon: number) =>
  `https://yandex.ru/maps/?pt=${lon.toFixed(6)},${lat.toFixed(6)}&z=16&l=map`;

function tgName(from: Obj): string {
  return (
    [str(from.first_name), str(from.last_name)].filter(Boolean).join(" ") || str(from.username)
  );
}

/** Событие Telegram (getUpdates) → общий вид. */
export function parseTelegramUpdate(update: unknown): InEvent {
  const u = obj(update);
  const cb = obj(u.callback_query);
  if (u.callback_query) {
    const from = obj(cb.from);
    const msg = obj(cb.message);
    return {
      type: "callback",
      extUser: str(from.id),
      extChat: str(obj(msg.chat).id) || str(from.id),
      name: tgName(from),
      username: str(from.username) || null,
      callbackId: str(cb.id),
      data: str(cb.data),
      messageId: str(msg.message_id) || null,
    };
  }
  const edited = u.edited_message ? obj(u.edited_message) : null;
  const m = edited ?? obj(u.message);
  const chat = obj(m.chat);
  const from = obj(m.from);
  // Только личная переписка с ботом: группы Telegram бот не ведёт.
  if (!m.message_id || chat.type !== "private" || from.is_bot) return { type: "ignore" };
  const user: InUser = {
    extUser: str(from.id),
    extChat: str(chat.id),
    name: tgName(from),
    username: str(from.username) || null,
  };
  const messageId = str(m.message_id);
  let text = str(m.text) || str(m.caption);
  if (edited) return { ...user, type: "edit", messageId, text };

  const start = text.match(/^\/start(?:@\w+)?(?:\s+(\S+))?\s*$/);
  if (start) return { ...user, type: "start", payload: start[1] ?? null };

  const files: InFile[] = [];
  let unsupported = false;
  const photos = Array.isArray(m.photo) ? (m.photo as Obj[]) : [];
  if (photos.length) {
    const best = photos[photos.length - 1];
    files.push({
      ref: str(best.file_id),
      name: `photo-${messageId}.jpg`,
      mime: "image/jpeg",
      size: num(best.file_size),
      width: num(best.width),
      height: num(best.height),
    });
  }
  const doc = m.document ?? m.video ?? m.audio ?? m.animation ?? m.video_note;
  if (doc) {
    const d = obj(doc);
    const kind = m.document ? "file" : m.video || m.video_note || m.animation ? "video" : "audio";
    const fallback = `${kind}-${messageId}.${kind === "video" ? "mp4" : kind === "audio" ? "mp3" : "bin"}`;
    const name = safeFileName(str(d.file_name), fallback);
    files.push({
      ref: str(d.file_id),
      name,
      mime: str(d.mime_type) || mimeFromName(name),
      size: num(d.file_size),
      duration: num(d.duration),
      width: num(d.width),
      height: num(d.height),
    });
  }
  if (m.voice) {
    const v = obj(m.voice);
    files.push({
      ref: str(v.file_id),
      name: `voice-${messageId}.ogg`,
      mime: str(v.mime_type) || "audio/ogg",
      size: num(v.file_size),
      voice: true,
      duration: num(v.duration),
    });
  }
  if (m.sticker) {
    const s = obj(m.sticker);
    if (!s.is_animated && !s.is_video) {
      files.push({
        ref: str(s.file_id),
        name: `sticker-${messageId}.webp`,
        mime: "image/webp",
        size: num(s.file_size),
        width: num(s.width),
        height: num(s.height),
      });
    } else text = text || `${str(s.emoji) || "🙂"} (стикер)`;
  }
  if (m.location && !m.venue) {
    const l = obj(m.location);
    const lat = num(l.latitude);
    const lon = num(l.longitude);
    if (lat !== undefined && lon !== undefined) text = `📍 Геопозиция: ${mapsLink(lat, lon)}`;
  }
  if (m.venue) {
    const v = obj(m.venue);
    const l = obj(v.location);
    const lat = num(l.latitude);
    const lon = num(l.longitude);
    text = [
      `📍 ${str(v.title)}`,
      str(v.address),
      lat !== undefined && lon !== undefined ? mapsLink(lat, lon) : "",
    ]
      .filter(Boolean)
      .join("\n");
  }
  if (m.contact) {
    const c = obj(m.contact);
    const name = [str(c.first_name), str(c.last_name)].filter(Boolean).join(" ");
    text = `👤 Контакт: ${[name, str(c.phone_number)].filter(Boolean).join(", ")}`;
  }
  if (m.poll) {
    const p = obj(m.poll);
    const opts = (Array.isArray(p.options) ? (p.options as Obj[]) : []).map(
      (o) => `• ${str(o.text)}`,
    );
    text = [`📊 Опрос: ${str(p.question)}`, ...opts].join("\n");
  }
  if (m.dice) text = str(obj(m.dice).emoji) || "🎲";
  const origin = obj(m.forward_origin);
  if (m.forward_origin) {
    const who =
      tgName(obj(origin.sender_user)) ||
      str(origin.sender_user_name) ||
      str(obj(origin.chat).title) ||
      str(obj(origin.sender_chat).title);
    text = `↪ Переслано${who ? ` от ${who}` : ""}${text ? `\n${text}` : ""}`;
  }
  if (!text && files.length === 0) unsupported = true;
  const reply = obj(m.reply_to_message);
  return {
    ...user,
    type: "message",
    messageId,
    text,
    files,
    replyTo: str(reply.message_id) || null,
    ...(str(m.media_group_id) ? { album: str(m.media_group_id) } : {}),
    ...(unsupported ? { unsupported } : {}),
  };
}

function maxUser(user: Obj, chatId: string): InUser {
  return {
    extUser: str(user.user_id),
    extChat: chatId,
    name: [str(user.first_name), str(user.last_name)].filter(Boolean).join(" ") || str(user.name),
    username: str(user.username) || null,
  };
}

/** Событие MAX (вебхук) → общий вид. */
export function parseMaxUpdate(update: unknown): InEvent {
  const u = obj(update);
  const type = str(u.update_type);
  if (type === "bot_started") {
    return {
      ...maxUser(obj(u.user), str(u.chat_id)),
      type: "start",
      payload: str(u.payload) || null,
    };
  }
  if (type === "message_callback") {
    const cb = obj(u.callback);
    const msg = obj(u.message);
    const user = obj(cb.user);
    return {
      ...maxUser(user, str(obj(msg.recipient).chat_id) || str(user.user_id)),
      type: "callback",
      callbackId: str(cb.callback_id),
      data: str(cb.payload),
      messageId: str(obj(msg.body).mid) || null,
    };
  }
  if (type === "message_removed") {
    return {
      type: "remove",
      extChat: str(u.chat_id),
      extUser: str(u.user_id) || null,
      messageId: str(u.message_id),
    };
  }
  if (type !== "message_created" && type !== "message_edited") return { type: "ignore" };
  const m = obj(u.message);
  const sender = obj(m.sender);
  const recipient = obj(m.recipient);
  if (recipient.chat_type !== "dialog" || sender.is_bot) return { type: "ignore" };
  const body = obj(m.body);
  const user = maxUser(sender, str(recipient.chat_id));
  const messageId = str(body.mid);
  let text = str(body.text);
  if (!messageId) return { type: "ignore" };
  if (type === "message_edited") return { ...user, type: "edit", messageId, text };

  const start = text.match(/^\/start(?:\s+(\S+))?\s*$/);
  if (start) return { ...user, type: "start", payload: start[1] ?? null };

  const files: InFile[] = [];
  const extra: string[] = [];
  const attachments = Array.isArray(body.attachments) ? (body.attachments as Obj[]) : [];
  attachments.forEach((a, i) => {
    const p = obj(a.payload);
    const url = str(p.url);
    switch (a.type) {
      case "image":
        if (url) files.push({ ref: url, name: `photo-${i + 1}.jpg`, mime: "image/jpeg" });
        break;
      case "video":
        if (url)
          files.push({
            ref: url,
            name: `video-${i + 1}.mp4`,
            mime: "video/mp4",
            duration: num(a.duration),
          });
        break;
      case "audio":
        if (url)
          files.push({
            ref: url,
            name: `voice-${i + 1}.ogg`,
            mime: "audio/ogg",
            voice: true,
            duration: num(a.duration),
          });
        break;
      case "file": {
        const name = safeFileName(str(a.filename) || str(p.filename), `file-${i + 1}`);
        if (url)
          files.push({
            ref: url,
            name,
            mime: mimeFromName(name),
            size: num(a.size) ?? num(p.size),
          });
        break;
      }
      case "sticker":
        if (url) files.push({ ref: url, name: `sticker-${i + 1}.webp`, mime: "image/webp" });
        break;
      case "location": {
        const lat = num(a.latitude) ?? num(p.latitude);
        const lon = num(a.longitude) ?? num(p.longitude);
        if (lat !== undefined && lon !== undefined)
          extra.push(`📍 Геопозиция: ${mapsLink(lat, lon)}`);
        break;
      }
      case "contact": {
        const info = obj(p.max_info);
        const vcf = str(p.vcf_info);
        const phone = vcf.match(/TEL[^:]*:([^\r\n]+)/)?.[1]?.trim() ?? "";
        const fn = vcf.match(/FN[^:]*:([^\r\n]+)/)?.[1]?.trim() ?? "";
        const name = fn || [str(info.first_name), str(info.last_name)].filter(Boolean).join(" ");
        extra.push(`👤 Контакт: ${[name, phone].filter(Boolean).join(", ")}`);
        break;
      }
      case "share":
        if (url && !text.includes(url)) extra.push([str(p.title), url].filter(Boolean).join("\n"));
        break;
    }
  });
  if (extra.length) text = [text, ...extra].filter(Boolean).join("\n");
  const link = obj(m.link);
  let replyTo: string | null = null;
  if (link.type === "reply")
    replyTo = str(obj(obj(link.message).body).mid) || str(obj(link.message).mid) || null;
  if (link.type === "forward") {
    const fwd = obj(link.message);
    const who = maxUser(obj(link.sender), "").name;
    const fwdText = str(obj(fwd).text) || str(obj(obj(fwd).body).text);
    text = [`↪ Переслано${who ? ` от ${who}` : ""}`, fwdText, text].filter(Boolean).join("\n");
  }
  return {
    ...user,
    type: "message",
    messageId,
    text,
    files,
    replyTo,
    ...(!text && files.length === 0 ? { unsupported: true } : {}),
  };
}

/** Ключ события для очереди (повтор того же события не задваивает). */
export function telegramUpdateKey(update: unknown): string | null {
  const id = obj(update).update_id;
  return typeof id === "number" ? `u${id}` : null;
}
export function maxUpdateKey(update: unknown): string {
  const u = obj(update);
  const m = obj(u.message);
  const id =
    str(obj(m.body).mid) ||
    str(obj(u.callback).callback_id) ||
    str(u.message_id) ||
    str(obj(u.user).user_id);
  return `${str(u.update_type)}:${str(u.timestamp)}:${id}`.slice(0, 200);
}

// ---------------------------------------------------------------- исходящее

export const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Подпись сообщения: «<b>Кто</b> · Где»; чат в боте один — только «Кто». */
export function headerHtml(author: string, chatTitle: string | null): string {
  return `<b>${escapeHtml(author)}</b>${chatTitle ? ` · ${escapeHtml(chatTitle)}` : ""}`;
}

/** Цитата, если сообщения, на которое ответили, нет в переписке с ботом. */
export function replyQuoteHtml(reply: { author: string; text: string } | null): string {
  if (!reply) return "";
  const t = reply.text.replace(/\s+/g, " ").trim();
  const short = t.length > 120 ? `${t.slice(0, 119)}…` : t;
  return `↩ <i>${escapeHtml(reply.author)}${short ? `: ${escapeHtml(short)}` : ""}</i>`;
}

/**
 * Длинный текст — частями не длиннее `limit`: по абзацам, строкам, словам.
 * Части без HTML (экранирование — после разбиения).
 */
export function splitText(text: string, limit: number): string[] {
  const out: string[] = [];
  let rest = text.trim();
  while (rest.length > limit) {
    let cut = rest.lastIndexOf("\n\n", limit);
    if (cut < limit / 2) cut = rest.lastIndexOf("\n", limit);
    if (cut < limit / 2) cut = rest.lastIndexOf(" ", limit);
    if (cut < limit / 2) cut = limit;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}

/** Длина текста без HTML-тегов и с раскрытыми сущностями — как считают мессенджеры. */
export function visibleLength(html: string): number {
  return html.replace(/<[^>]+>/g, "").replace(/&(lt|gt|amp);/g, "x").length;
}

export type SendKind = "photo" | "video" | "voice" | "audio" | "document";

/** Как отправить файл чата в мессенджер. */
export function sendKind(
  messenger: Messenger,
  a: { mime: string; voice?: boolean; size?: number },
): SendKind {
  const mime = (a.mime || "").toLowerCase();
  if (mime.startsWith("image/") && !mime.includes("svg") && !mime.includes("heic")) {
    // Telegram: sendPhoto — до 10 МБ и не gif (gif — анимацией, отправим файлом).
    if (messenger === "telegram" && ((a.size ?? 0) > 10 * 1024 * 1024 || mime === "image/gif"))
      return "document";
    return "photo";
  }
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) {
    // Голосовое Telegram — только OGG Opus, MP3 и M4A; запись браузера (webm) — файлом.
    const tgVoice = /ogg|opus|mpeg|mp3|mp4|m4a|aac/.test(mime);
    if (a.voice && (messenger === "max" || tgVoice)) return "voice";
    return messenger === "telegram" && !/mpeg|mp3|mp4|m4a/.test(mime) ? "document" : "audio";
  }
  return "document";
}

export function formatSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} КБ`;
  return `${(bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0).replace(".", ",")} МБ`;
}

// ---------------------------------------------------------------- уведомление

function cut(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

/**
 * Текст уведомления в мессенджере: раздел курсивом, заголовок полужирным,
 * ниже текст (как в письме — с «кто», его дописывает база). Не длиннее
 * предела мессенджера: длинный текст обрезается — целиком он в портале.
 */
export function notificationHtml(
  n: { kind: string; title: string; body: string | null },
  messenger: Messenger,
): string {
  const section = notifSection(n.kind).label;
  const title = cut(n.title.trim() || "Уведомление", 300);
  const head = `<i>${escapeHtml(section)}</i>\n<b>${escapeHtml(title)}</b>`;
  const room = LIMITS[messenger].text - head.length - 200;
  const body = (n.body ?? "").trim();
  return body ? `${head}\n${escapeHtml(cut(body, Math.max(100, room)))}` : head;
}

/** «Открыть в портале»: адрес портала + путь уведомления (только https). */
export function portalLink(base: string | undefined, url: string | null): string | null {
  const root = (base ?? "").replace(/\/+$/, "");
  if (!/^https:\/\/[^\s/]+/.test(root)) return null;
  if (!url || !url.startsWith("/") || url.startsWith("//")) return `${root}/notifications`;
  return `${root}${url}`;
}

// ---------------------------------------------------------------- кнопки

export type Button = { text: string; data?: string; url?: string };

/**
 * Данные кнопок (Telegram — до 64 байт): `s:<сообщение>:<чат>` — отправить
 * ждущее сообщение в этот чат, `v:<отправка>:<вариант>` — голос в опросе, `login:email` / `login:password` / `cancel` — вход.
 */
export type CallbackData =
  | { kind: "send"; pendingId: number; chatId: string }
  | { kind: "vote"; outboxId: number; index: number }
  | { kind: "login"; method: "email" | "password" }
  | { kind: "cancel" }
  | { kind: "unknown" };

const SEND_RE = /^s:(\d{1,15}):([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;

export function parseCallback(data: string): CallbackData {
  const send = data.match(SEND_RE);
  if (send) return { kind: "send", pendingId: Number(send[1]), chatId: send[2] };
  const vote = data.match(/^v:(\d{1,15}):(\d{1,2})$/);
  if (vote) return { kind: "vote", outboxId: Number(vote[1]), index: Number(vote[2]) };
  if (data === "login:email") return { kind: "login", method: "email" };
  if (data === "login:password") return { kind: "login", method: "password" };
  if (data === "cancel") return { kind: "cancel" };
  return { kind: "unknown" };
}

export const sendButton = (pendingId: number, chatId: string, title: string): Button => ({
  text: title.slice(0, 60),
  data: `s:${pendingId}:${chatId}`,
});

export function pollButtons(
  outboxId: number,
  options: { text: string; count: number; mine?: boolean }[],
  closed: boolean,
): Button[][] {
  if (closed) return [];
  return options.map((o, i) => [
    {
      text: `${o.mine ? "✓ " : ""}${o.text}${o.count ? ` · ${o.count}` : ""}`.slice(0, 60),
      data: `v:${outboxId}:${i + 1}`,
    },
  ]);
}

export function pollText(poll: {
  question: string;
  options: { text: string; count: number }[];
  closed: boolean;
}) {
  const lines = [`📊 <b>${escapeHtml(poll.question)}</b>`];
  if (poll.closed) {
    lines.push(
      ...poll.options.map((o) => `• ${escapeHtml(o.text)} — ${o.count}`),
      "<i>Опрос закрыт</i>",
    );
  } else lines.push("<i>Выберите вариант кнопкой ниже</i>");
  return lines.join("\n");
}

// ---------------------------------------------------------------- вход

/** Команда боту: /chats, /help, /logout (/stop), /cancel — с @ботом или без, «Отмена». */
export function parseCommand(text: string): "chats" | "help" | "logout" | "cancel" | null {
  const m = text.trim().match(/^\/([a-z]+)(?:@\w+)?$/i);
  if (!m) return /^отмена$/i.test(text.trim()) ? "cancel" : null;
  const c = m[1].toLowerCase();
  if (c === "stop") return "logout";
  return c === "chats" || c === "help" || c === "logout" || c === "cancel" ? c : null;
}

export function looksLikeEmail(text: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(text.trim());
}

/** Код из письма: шесть цифр, пробелы и дефисы не в счёт. */
export function parseCode(text: string): string | null {
  const digits = text.replace(/[\s-]/g, "");
  return /^\d{6}$/.test(digits) ? digits : null;
}

/** Ошибки базы при отправке из мессенджера — понятным текстом. */
export function postErrorText(message: string): string {
  if (message.includes("chat_bot_channel_read_only")) return CHANNEL_READ_ONLY;
  if (message.includes("chat_post_admins_only"))
    return "В этот чат пишут только администраторы — сообщение не отправлено.";
  if (message.includes("chat_topic_closed")) return "Тема закрыта — сообщение не отправлено.";
  if (message.includes("chat_forbidden"))
    return "Вы больше не участник этого чата — сообщение не отправлено.";
  if (message.includes("messenger_no_access"))
    return "Доступ к порталу закрыт — сообщения не передаются.";
  if (message.includes("chat_message_too_long"))
    return "Сообщение слишком длинное (до 10 000 знаков).";
  return "Не удалось отправить сообщение. Попробуйте ещё раз.";
}

export const CHANNEL_READ_ONLY =
  "Это канал: его сообщения приходят сюда, но написать в него отсюда нельзя.";

export type BotChat = { chat_id: string; title: string; channel: boolean; writable: boolean };

/**
 * Куда отправить написанное боту: ответ на сообщение — в его чат, чат для
 * письма один — сразу в него, несколько — спросить (`ask`), писать некуда —
 * объяснить (`stop`).
 */
export function routeMessage(
  chats: BotChat[],
  replyChatId: string | null,
): { to: string } | { ask: BotChat[] } | { stop: string } {
  const replied = replyChatId ? chats.find((c) => c.chat_id === replyChatId) : undefined;
  if (replied) return replied.channel ? { stop: CHANNEL_READ_ONLY } : { to: replied.chat_id };
  const writable = chats.filter((c) => c.writable);
  if (writable.length === 1) return { to: writable[0].chat_id };
  if (writable.length > 1) return { ask: writable };
  if (chats.length === 0)
    return {
      stop: "Вас пока нет в чатах портала, подключённых к этому боту, — отправить сообщение некуда.",
    };
  return {
    stop: chats.every((c) => c.channel)
      ? CHANNEL_READ_ONLY
      : "В этот чат пишут только администраторы — сообщение не отправлено.",
  };
}
