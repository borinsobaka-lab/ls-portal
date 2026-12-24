/**
 * Содержимое пуша сотруднику (портал, не клиентское приложение): заголовок,
 * текст (у задач — со строкой «кто»), куда ведёт нажатие, метка группы,
 * аватарка автора и число непрочитанного для значка на иконке. Читает его service worker портала (public/sw.js). Поля короткие:
 * тело пуша — до ~4 КБ, а русские буквы — по 2 байта.
 */
import { MAX_PAYLOAD_BYTES } from "@/lib/push/payload";
import { avatarPublicUrl, notifBodyWithActor } from "./present";

export type PortalPushRow = {
  notif_id: string;
  title: string;
  body: string | null;
  url: string | null;
  tag: string;
  unread: number;
  /** Вид уведомления (`chat.direct`, `task.assigned`…). */
  kind?: string | null;
  /** Кто написал или сделал: строка «кто» в тексте и аватарка значком. */
  actor_name?: string | null;
  actor_avatar?: string | null;
  /** Доставка этому устройству: по ней звонок отклоняют из уведомления. */
  delivery_id?: string;
};

/** Пуш «вам звонят» (не «Пропущенный видеозвонок»): в ссылке — сам звонок. */
export const isRinging = (row: Pick<PortalPushRow, "kind" | "url">) =>
  row.kind === "chat.call" && /[?&]call=/.test(row.url ?? "");

export type PortalPushPayload = {
  /** Заголовок. */
  t: string;
  /** Текст. */
  b: string;
  /** Путь в портале ('/chats/…'), null — центр уведомлений. */
  u: string | null;
  /** Метка: уведомления одного чата заменяют друг друга, а не копятся. */
  g: string;
  /** id строки ленты — отметить прочитанным по нажатию. */
  n: string;
  /** Непрочитанных уведомлений — значок на иконке приложения. */
  c: number;
  /** Значок уведомления — аватарка автора (нет — значок портала). */
  i?: string;
  /** Вид уведомления: звонок держится на экране, пока не ответят (sw.js). */
  k?: string;
  /** Звонят сейчас: id доставки — кнопки «Ответить» и «Отклонить» (sw.js). */
  d?: string;
};

const MAX_TITLE = 150;
const MAX_BODY = 600;

function clip(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length <= max
    ? text
    : chars
        .slice(0, max - 1)
        .join("")
        .trimEnd() + "…";
}

const bytes = (text: string) => new TextEncoder().encode(text).length;

/** Только путь внутри портала: внешняя ссылка из базы сюда не попадает. */
export function portalPath(url: string | null | undefined): string | null {
  const value = (url ?? "").trim();
  return value.startsWith("/") && !value.startsWith("//") ? value : null;
}

export function buildPortalPushPayload(
  row: PortalPushRow,
  opts: { supabaseUrl?: string | null } = {},
): string {
  const title = row.title.trim() || "Уведомление";
  const body = notifBodyWithActor({
    kind: row.kind ?? "",
    title,
    body: row.body,
    actor_name: row.actor_name ?? null,
  });
  const icon = avatarPublicUrl(opts.supabaseUrl, row.actor_avatar);
  const payload: PortalPushPayload = {
    t: clip(title, MAX_TITLE),
    b: clip(body, MAX_BODY),
    u: portalPath(row.url),
    g: clip(row.tag, 200),
    n: row.notif_id,
    c: Math.max(0, Math.floor(row.unread || 0)),
    ...(icon && icon.length <= 500 ? { i: icon } : {}),
    ...(row.kind && row.kind.length <= 60 ? { k: row.kind } : {}),
    ...(isRinging(row) && row.delivery_id ? { d: row.delivery_id } : {}),
  };
  let json = JSON.stringify(payload);
  while (bytes(json) > MAX_PAYLOAD_BYTES && payload.b.length > 0) {
    const next = Math.floor(Array.from(payload.b).length * 0.8);
    payload.b = next < 2 ? "" : clip(payload.b, next);
    json = JSON.stringify(payload);
  }
  if (bytes(json) > MAX_PAYLOAD_BYTES) {
    payload.u = null;
    json = JSON.stringify(payload);
  }
  return json;
}
