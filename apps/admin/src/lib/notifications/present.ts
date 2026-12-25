/**
 * Как уведомление выглядит для человека (решение владельца 2026-12-14:
 * «что, где, от кого» должно быть понятно с первого взгляда) — общие правила
 * для ленты, всплывающего уведомления в открытом портале, пуша и письма.
 * Тексты (заголовок, текст, ссылка) собирает база — здесь только подача:
 * раздел, строка «кто», день в ленте, когда показывать всплывающее.
 */
export type NotifSectionKey =
  | "chats"
  | "tasks"
  | "calendar"
  | "company"
  | "analytics"
  | "account"
  | "dev"
  | "other";

export type NotifSection = { key: NotifSectionKey; label: string };

const SECTIONS: Record<NotifSectionKey, NotifSection> = {
  chats: { key: "chats", label: "Чаты" },
  tasks: { key: "tasks", label: "Задачи" },
  calendar: { key: "calendar", label: "Календарь" },
  company: { key: "company", label: "Компания" },
  analytics: { key: "analytics", label: "Аналитика" },
  account: { key: "account", label: "Мой аккаунт" },
  dev: { key: "dev", label: "Разработка" },
  other: { key: "other", label: "Портал" },
};

/** Раздел портала по виду уведомления (`chat.mention` → «Чаты»). */
export function notifSection(kind: string): NotifSection {
  const prefix = kind.split(".")[0];
  if (prefix === "chat") return SECTIONS.chats;
  if (prefix === "task") return SECTIONS.tasks;
  if (prefix === "cal") return SECTIONS.calendar;
  if (prefix === "company") return SECTIONS.company;
  if (prefix === "inbox") return SECTIONS.analytics;
  // Про саму учётную запись: подключён ИИ-агент (MCP.md).
  if (prefix === "portal") return SECTIONS.account;
  if (prefix === "dev") return SECTIONS.dev;
  return SECTIONS.other;
}

type Textual = {
  kind: string;
  title: string;
  body: string | null;
  actor_name: string | null;
};

/** Имя автора уже есть в заголовке или тексте (чаты пишут его сами). */
function actorMentioned(item: Textual): boolean {
  const name = item.actor_name?.trim();
  if (!name) return true;
  return item.title.includes(name) || (item.body ?? "").includes(name);
}

/** Кто — если из заголовка и текста этого не видно (задачи: «Вам поставили задачу»). */
export function notifActorLine(item: Textual): string | null {
  return actorMentioned(item) ? null : item.actor_name!.trim();
}

/** Строка под текстом в ленте: «Задачи · Иван Петров». */
export function notifMeta(item: Textual): string {
  const actor = notifActorLine(item);
  const section = notifSection(item.kind).label;
  return actor ? `${section} · ${actor}` : section;
}

/** Текст пуша и всплывающего: текст уведомления и строка «кто», если её нет. */
export function notifBodyWithActor(item: Textual): string {
  const body = (item.body ?? "").trim();
  const actor = notifActorLine(item);
  if (!actor) return body;
  return body ? `${body}\n${actor}` : actor;
}

/** Событие Realtime `notif` (notif_broadcast в базе). */
export type NotifLiveEvent = Textual & {
  /** Строка ленты; null — только всплывающее (личное сообщение, пока человек на портале). */
  id?: string | null;
  url: string | null;
  actor_id: string | null;
  actor_avatar: string | null;
  count?: number;
  /** Есть в ленте «Уведомлений» (у сообщений чатов — нет: они в самих чатах). */
  feed: boolean;
  /** Вид не выключен, нет «Не беспокоить» и тихих часов. */
  toast: boolean;
};

/** Путь без параметров: '/chats/1?m=5' → '/chats/1'. */
export function pathOf(url: string | null | undefined): string | null {
  if (!url || !url.startsWith("/") || url.startsWith("//")) return null;
  return url.split(/[?#]/)[0].replace(/\/+$/, "") || "/";
}

/** Как открытая вкладка подаёт уведомление (решение владельца 2026-12-16 —
 * «уведомления должны приходить всегда, со звуком»):
 * - `toast` — карточка в углу портала со звуком;
 * - `system` — системное уведомление этого браузера (со звуком системы):
 *   человек не смотрит на вкладку, а пуши на этот браузер не подписаны;
 * - `none` — не нужно: смотрит в этот самый чат, звонок звонит своим окном,
 *   вид выключен или «Не беспокоить», или придёт пуш (подписка есть).
 */
export type NotifDelivery = "toast" | "system" | "none";

export function notifDelivery(
  event: Pick<NotifLiveEvent, "kind" | "url" | "toast">,
  state: {
    visible: boolean;
    focused: boolean;
    pushHere: boolean;
    /** Системные уведомления разрешены в этом браузере. */
    canNotify: boolean;
    pathname: string;
  },
): NotifDelivery {
  if (!event.toast || event.kind === "chat.call") return "none";
  if (state.visible && state.focused) {
    const sameChat = event.kind.startsWith("chat.") && pathOf(event.url) === pathOf(state.pathname);
    return sameChat ? "none" : "toast";
  }
  // Человек не смотрит на портал: уведомление обязано дойти.
  if (state.pushHere) return "none";
  return state.canNotify ? "system" : "toast";
}

const DAY_MS = 24 * 60 * 60 * 1000;

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** Заголовок дня в ленте: «Сегодня», «Вчера», «12 декабря», «12 декабря 2025». */
export function notifDayLabel(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const days = Math.round((startOfDay(now) - startOfDay(d)) / DAY_MS);
  if (days <= 0) return "Сегодня";
  if (days === 1) return "Вчера";
  return d.toLocaleDateString("ru-RU", {
    day: "numeric",
    month: "long",
    ...(d.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}

/** Лента по дням, порядок строк сохраняется. */
export function groupByDay<T extends { updated_at: string }>(
  items: T[],
  now = new Date(),
): { label: string; items: T[] }[] {
  const groups: { label: string; items: T[] }[] = [];
  for (const item of items) {
    const label = notifDayLabel(item.updated_at, now);
    const last = groups[groups.length - 1];
    if (last?.label === label) last.items.push(item);
    else groups.push({ label, items: [item] });
  }
  return groups;
}

/**
 * Публичный адрес аватарки (бакет `avatars` открыт на чтение) — значок пуша.
 * Только путь внутри бакета или готовая https-ссылка.
 */
export function avatarPublicUrl(
  supabaseUrl: string | null | undefined,
  value: string | null | undefined,
): string | null {
  const v = (value ?? "").trim();
  if (!v) return null;
  if (/^https:\/\//.test(v)) return v;
  if (/^[a-z]+:/i.test(v) || v.startsWith("//") || v.includes("..")) return null;
  const base = (supabaseUrl ?? "").trim().replace(/\/+$/, "");
  if (!/^https?:\/\//.test(base)) return null;
  const path = v.replace(/^\/+/, "").split("/").map(encodeURIComponent).join("/");
  return `${base}/storage/v1/object/public/avatars/${path}`;
}
