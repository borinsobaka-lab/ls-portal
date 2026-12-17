/**
 * Уведомления портала в Telegram и MAX
 * (db/migrations/2026-12-17_zzzz_messenger_notifications.sql) — логика без
 * сети и базы: разбор событий ботов (только то, что нужно для входа),
 * текст уведомления, ссылка «Открыть в портале», команды и шаги входа.
 * Тесты — logic.test.ts.
 */
import { notifSection } from "@/lib/notifications/present";

export type Messenger = "telegram" | "max";
export const MESSENGERS: Messenger[] = ["telegram", "max"];
export const MESSENGER_LABEL: Record<Messenger, string> = { telegram: "Telegram", max: "MAX" };

/** Предел текста сообщения бота. */
export const TEXT_LIMIT: Record<Messenger, number> = { telegram: 4096, max: 4000 };

// ---------------------------------------------------------------- входящее

export type InUser = { extUser: string; extChat: string; name: string; username: string | null };

export type InEvent =
  | (InUser & { type: "message"; messageId: string; text: string })
  | (InUser & { type: "start"; payload: string | null })
  | (InUser & { type: "callback"; callbackId: string; data: string })
  | { type: "ignore" };

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" ? (v as Obj) : {});
const str = (v: unknown): string =>
  typeof v === "string" ? v : typeof v === "number" ? String(v) : "";

function tgName(from: Obj): string {
  return (
    [str(from.first_name), str(from.last_name)].filter(Boolean).join(" ") || str(from.username)
  );
}

/** Событие Telegram (getUpdates) → общий вид. Только личная переписка с ботом. */
export function parseTelegramUpdate(update: unknown): InEvent {
  const u = obj(update);
  if (u.callback_query) {
    const cb = obj(u.callback_query);
    const from = obj(cb.from);
    return {
      type: "callback",
      extUser: str(from.id),
      extChat: str(obj(obj(cb.message).chat).id) || str(from.id),
      name: tgName(from),
      username: str(from.username) || null,
      callbackId: str(cb.id),
      data: str(cb.data),
    };
  }
  const m = obj(u.message);
  const chat = obj(m.chat);
  const from = obj(m.from);
  if (!m.message_id || chat.type !== "private" || from.is_bot) return { type: "ignore" };
  const user: InUser = {
    extUser: str(from.id),
    extChat: str(chat.id),
    name: tgName(from),
    username: str(from.username) || null,
  };
  const text = str(m.text) || str(m.caption);
  const start = text.match(/^\/start(?:@\w+)?(?:\s+(\S+))?\s*$/);
  if (start) return { ...user, type: "start", payload: start[1] ?? null };
  return { ...user, type: "message", messageId: str(m.message_id), text };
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
    const user = obj(cb.user);
    return {
      ...maxUser(user, str(obj(obj(u.message).recipient).chat_id) || str(user.user_id)),
      type: "callback",
      callbackId: str(cb.callback_id),
      data: str(cb.payload),
    };
  }
  if (type !== "message_created") return { type: "ignore" };
  const m = obj(u.message);
  const sender = obj(m.sender);
  const recipient = obj(m.recipient);
  if (recipient.chat_type !== "dialog" || sender.is_bot) return { type: "ignore" };
  const body = obj(m.body);
  const messageId = str(body.mid);
  if (!messageId) return { type: "ignore" };
  const user = maxUser(sender, str(recipient.chat_id));
  const text = str(body.text);
  const start = text.match(/^\/start(?:\s+(\S+))?\s*$/);
  if (start) return { ...user, type: "start", payload: start[1] ?? null };
  return { ...user, type: "message", messageId, text };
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

// ---------------------------------------------------------------- уведомление

export const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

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
  const room = TEXT_LIMIT[messenger] - head.length - 200;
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

// ---------------------------------------------------------------- кнопки и вход

export type Button = { text: string; data?: string; url?: string };

export type CallbackData =
  | { kind: "login"; method: "email" | "password" }
  | { kind: "cancel" }
  | { kind: "unknown" };

export function parseCallback(data: string): CallbackData {
  if (data === "login:email") return { kind: "login", method: "email" };
  if (data === "login:password") return { kind: "login", method: "password" };
  if (data === "cancel") return { kind: "cancel" };
  return { kind: "unknown" };
}

/** Команда боту: /help, /logout, /cancel (с @ботом или без), «Отмена». */
export function parseCommand(text: string): "help" | "logout" | "cancel" | null {
  const m = text.trim().match(/^\/([a-z]+)(?:@\w+)?$/i);
  if (!m) return /^отмена$/i.test(text.trim()) ? "cancel" : null;
  const c = m[1].toLowerCase();
  if (c === "stop") return "logout";
  return c === "help" || c === "logout" || c === "cancel" ? c : null;
}

export function looksLikeEmail(text: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(text.trim());
}

/** Код из письма: шесть цифр, пробелы и дефисы не в счёт. */
export function parseCode(text: string): string | null {
  const digits = text.replace(/[\s-]/g, "");
  return /^\d{6}$/.test(digits) ? digits : null;
}

/** Ссылка на бота (с токеном входа из настроек портала). */
export function botLink(messenger: Messenger, username: string, token?: string): string {
  const base = messenger === "telegram" ? `https://t.me/${username}` : `https://max.ru/${username}`;
  return token ? `${base}?start=${encodeURIComponent(token)}` : base;
}
