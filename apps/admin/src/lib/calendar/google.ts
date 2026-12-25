/**
 * Интеграция календаря с Google — логика без сети и React
 * (db/migrations/2026-12-16_zz_calendar_google.sql). Тест — google.test.ts.
 *
 * - `toGoogleEvent` — событие портала → тело события Google: время в поясе
 *   события, повтор правилом RFC 5545 (наш «по рабочим дням» — «пн–пт» без
 *   будних выходных производственного календаря), отменённые повторения —
 *   EXDATE, свои напоминания, ссылка на событие в портале. Участников не
 *   передаём: Google разослал бы им приглашения.
 * - `exportPlan` — что создать, обновить, удалить в Google (по хэшу тела).
 * - `fromGoogleEvent` — событие Google → строка `cal_google_events`; наше
 *   же выгруженное и отклонённое не загружаем.
 */
import type { CallProvider, RRule } from "./types";
import { marked } from "marked";
import { callTitle, eventColorOf, normalizeMonthdays } from "./logic";
import { localDay, localTime, zoned } from "@/lib/tasks/logic";

/** Метка выгруженного порталом события в Google (extendedProperties.private). */
const EXPORT_MARK = "lfp_event";
/** Наш id события в Google: «lfp» + uuid без дефисов (буквы base32hex). */
export const googleEventId = (eventId: string) => `lfp${eventId.replace(/-/g, "").toLowerCase()}`;

export const IMPORT_PAST_DAYS = 60;
export const IMPORT_FUTURE_DAYS = 365;

/** Событие портала для выгрузки (`cal_google_export_rows`). */
export type ExportEvent = {
  id: string;
  title: string;
  description: string | null;
  location: string | null;
  all_day: boolean;
  starts_at: string;
  ends_at: string;
  tz: string;
  day_from: string;
  day_to: string;
  rrule: RRule | null;
  exdates: string[];
  video: boolean;
  /** Звонок в Zoom или Телемосте — ссылка на встречу. */
  call_url?: string | null;
  call_provider?: CallProvider;
  /** Свой цвет события (ключ палитры или прежний) или null. */
  color?: string | null;
  reminders: number[] | null;
  off_weekdays: string[] | null;
};

export type ExportLink = { event_id: string; gcal_id: string; gevent_id: string; hash: string };

export type ExportRows = {
  export_enabled: boolean;
  export_target: "own" | "primary";
  own_calendar_id: string | null;
  tz: string;
  events: ExportEvent[];
  links: ExportLink[];
};

/** Сколько событий отдаёт база за раз (`limit 3000`): больше — не удаляем «лишние». */
export const EXPORT_ROWS_LIMIT = 3000;

export type GoogleEventBody = {
  id: string;
  status: "confirmed";
  summary: string;
  description: string;
  location?: string;
  colorId?: string;
  start: { date: string } | { dateTime: string; timeZone: string };
  end: { date: string } | { dateTime: string; timeZone: string };
  recurrence?: string[];
  reminders: { useDefault: false; overrides: { method: "popup"; minutes: number }[] };
  extendedProperties: { private: Record<string, string> };
  source?: { title: string; url: string };
};

const pad = (n: number) => String(n).padStart(2, "0");
const compactDay = (day: string) => day.replace(/-/g, "");

/** Момент UTC в формате RFC 5545: «20261216T070000Z». */
function utcStamp(d: Date): string {
  return (
    `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`
  );
}

const BYDAY = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];

/** «День месяца» как у портала: 31-е в коротком месяце — последний день. */
function monthDayRule(day: number): string {
  if (day <= 28) return `BYMONTHDAY=${day}`;
  const days = Array.from({ length: day - 27 }, (_, i) => 28 + i).join(",");
  return `BYMONTHDAY=${days};BYSETPOS=-1`;
}

/**
 * Несколько чисел месяца. Одно число — как у портала точно (`monthDayRule`);
 * несколько — 31-е становится «последним днём» (-1), 29-е и 30-е Google
 * пропустит в коротком феврале (портал ставит их на последний день).
 */
function monthDaysRule(days: number[]): string {
  if (days.length === 1) return monthDayRule(days[0]);
  const list = [...new Set(days.map((d) => (d === 31 ? -1 : d)))];
  return `BYMONTHDAY=${list.join(",")}`;
}

/** Строки recurrence Google: RRULE и EXDATE. */
export function recurrenceLines(ev: ExportEvent): string[] {
  const r = ev.rrule;
  if (!r) return [];
  const interval = Math.max(1, Math.round(r.interval ?? 1));
  const startDay = ev.all_day ? ev.day_from : localDay(new Date(ev.starts_at), ev.tz);
  const [, month, dom] = startDay.split("-").map(Number);
  const parts: string[] = [];
  switch (r.freq) {
    case "daily":
      parts.push("FREQ=DAILY");
      if (interval > 1) parts.push(`INTERVAL=${interval}`);
      break;
    case "workdays":
      parts.push("FREQ=WEEKLY", "BYDAY=MO,TU,WE,TH,FR");
      break;
    case "weekly": {
      parts.push("FREQ=WEEKLY");
      if (interval > 1) parts.push(`INTERVAL=${interval}`);
      const days = (r.weekdays ?? []).filter((d) => d >= 1 && d <= 7).sort((a, b) => a - b);
      if (days.length) parts.push(`BYDAY=${days.map((d) => BYDAY[d - 1]).join(",")}`);
      parts.push("WKST=MO");
      break;
    }
    case "monthly":
      parts.push("FREQ=MONTHLY");
      if (interval > 1) parts.push(`INTERVAL=${interval}`);
      parts.push(monthDaysRule(r.monthdays?.length ? normalizeMonthdays(r.monthdays) : [dom]));
      break;
    case "yearly":
      parts.push("FREQ=YEARLY");
      if (interval > 1) parts.push(`INTERVAL=${interval}`);
      if (dom > 28) parts.push(`BYMONTH=${month}`, monthDayRule(dom));
      break;
    default:
      return [];
  }
  if (r.until) {
    parts.push(
      ev.all_day
        ? `UNTIL=${compactDay(r.until)}`
        : // Конец последнего дня в поясе события.
          `UNTIL=${utcStamp(new Date(zoned(r.until, "23:59", ev.tz).getTime() + 59_000))}`,
    );
  }
  const lines = [`RRULE:${parts.join(";")}`];

  // Отменённые повторения и будние выходные «по рабочим дням».
  const ex = new Set<string>();
  const time = ev.all_day ? null : localTime(new Date(ev.starts_at), ev.tz).replace(":", "") + "00";
  for (const x of ev.exdates ?? []) {
    const d = new Date(x);
    if (Number.isNaN(d.getTime())) continue;
    const day = compactDay(localDay(d, ev.tz));
    ex.add(ev.all_day ? day : `${day}T${localTime(d, ev.tz).replace(":", "")}00`);
  }
  if (r.freq === "workdays") {
    for (const day of ev.off_weekdays ?? []) {
      ex.add(ev.all_day ? compactDay(day) : `${compactDay(day)}T${time}`);
    }
  }
  const sorted = [...ex].sort();
  for (let i = 0; i < sorted.length; i += 50) {
    const chunk = sorted.slice(i, i + 50).join(",");
    lines.push(ev.all_day ? `EXDATE;VALUE=DATE:${chunk}` : `EXDATE;TZID=${ev.tz}:${chunk}`);
  }
  return lines;
}

/** Напоминания Google: «за N минут», не больше 5 и не позже начала. */
export function googleReminders(minutes: number[] | null): { method: "popup"; minutes: number }[] {
  return [...new Set(minutes ?? [])]
    .filter((m) => Number.isFinite(m) && m >= 0 && m <= 40320)
    .sort((a, b) => a - b)
    .slice(0, 5)
    .map((m) => ({ method: "popup" as const, minutes: m }));
}

export function toGoogleEvent(
  ev: ExportEvent,
  portal: { name: string; url: string | null },
): GoogleEventBody {
  const link = portal.url ? `${portal.url}/calendar?event=${ev.id}` : null;
  // Описание — Markdown из редактора портала; Google показывает HTML.
  const notes = [
    ev.description?.trim() ? descriptionHtml(ev.description) : null,
    ev.call_url
      ? `<p>${callTitle(ev.call_provider ?? "zoom")}: <a href="${escapeHtml(ev.call_url)}">${escapeHtml(ev.call_url)}</a></p>`
      : null,
    link
      ? `<p>Событие в ${escapeHtml(portal.name)}: <a href="${escapeHtml(link)}">${escapeHtml(link)}</a></p>`
      : `<p>Событие из ${escapeHtml(portal.name)}.</p>`,
  ].filter(Boolean);
  const body: GoogleEventBody = {
    id: googleEventId(ev.id),
    status: "confirmed",
    summary: ev.title,
    description: notes.join("\n"),
    start: ev.all_day
      ? { date: ev.day_from }
      : { dateTime: new Date(ev.starts_at).toISOString(), timeZone: ev.tz },
    end: ev.all_day
      ? { date: nextDay(ev.day_to < ev.day_from ? ev.day_from : ev.day_to) }
      : { dateTime: new Date(ev.ends_at).toISOString(), timeZone: ev.tz },
    reminders: { useDefault: false, overrides: googleReminders(ev.reminders) },
    extendedProperties: { private: { [EXPORT_MARK]: ev.id } },
  };
  if (ev.location) body.location = ev.location;
  const color = eventColorOf(ev.color);
  if (color) body.colorId = color.google;
  const recurrence = recurrenceLines(ev);
  if (recurrence.length) body.recurrence = recurrence;
  if (link) body.source = { title: portal.name, url: link };
  return body;
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Markdown описания → HTML для Google (сырой HTML из текста — экранируется). */
function descriptionHtml(md: string): string {
  const html = marked.parse(md.trim(), {
    gfm: true,
    breaks: true,
    async: false,
    renderer: htmlSafeRenderer,
  });
  return html.trim();
}
const htmlSafeRenderer = new marked.Renderer();
htmlSafeRenderer.html = ({ text }) => escapeHtml(text);
htmlSafeRenderer.image = ({ text }) => escapeHtml(text);

function nextDay(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

/** Строка для хэша: календарь Google и тело события (порядок ключей — постоянный). */
const exportSignature = (gcalId: string, body: GoogleEventBody) => JSON.stringify([gcalId, body]);

export type ExportOp =
  | { kind: "insert"; eventId: string; gcalId: string; body: GoogleEventBody; sign: string }
  | {
      kind: "update";
      eventId: string;
      gcalId: string;
      geventId: string;
      body: GoogleEventBody;
      sign: string;
    }
  | { kind: "delete"; eventId: string; gcalId: string; geventId: string };

/**
 * План выгрузки. `hash` — функция хэша (сервер — SHA-256), `target` —
 * календарь Google, куда выгружаем сейчас. Событие ушло из выборки —
 * удалить из Google; выгружено в другой календарь (сменили «куда») —
 * удалить там и создать здесь.
 */
export function exportPlan(
  rows: Pick<ExportRows, "events" | "links">,
  target: string | null,
  portal: { name: string; url: string | null },
  hash: (s: string) => string,
): ExportOp[] {
  const ops: ExportOp[] = [];
  const links = new Map(rows.links.map((l) => [l.event_id, l]));
  const seen = new Set<string>();
  if (target) {
    for (const ev of rows.events) {
      seen.add(ev.id);
      const body = toGoogleEvent(ev, portal);
      const sign = hash(exportSignature(target, body));
      const link = links.get(ev.id);
      if (!link) {
        ops.push({ kind: "insert", eventId: ev.id, gcalId: target, body, sign });
      } else if (link.gcal_id !== target) {
        ops.push({
          kind: "delete",
          eventId: ev.id,
          gcalId: link.gcal_id,
          geventId: link.gevent_id,
        });
        ops.push({ kind: "insert", eventId: ev.id, gcalId: target, body, sign });
      } else if (link.hash !== sign) {
        ops.push({
          kind: "update",
          eventId: ev.id,
          gcalId: target,
          geventId: link.gevent_id,
          body,
          sign,
        });
      }
    }
  }
  // Базе не хватило лимита — «лишними» считать нельзя: удалим только при полном списке.
  if (rows.events.length < EXPORT_ROWS_LIMIT) {
    for (const link of rows.links) {
      if (seen.has(link.event_id)) continue;
      ops.push({
        kind: "delete",
        eventId: link.event_id,
        gcalId: link.gcal_id,
        geventId: link.gevent_id,
      });
    }
  }
  // Сначала удаления (смена календаря), потом создание и правка.
  return [...ops.filter((o) => o.kind === "delete"), ...ops.filter((o) => o.kind !== "delete")];
}

// ---- Из Google ------------------------------------------------------------------------

/** Событие Google (поля из events.list). */
export type GoogleApiEvent = {
  id?: string;
  status?: string;
  summary?: string;
  description?: string;
  location?: string;
  htmlLink?: string;
  hangoutLink?: string;
  eventType?: string;
  start?: { date?: string; dateTime?: string };
  end?: { date?: string; dateTime?: string };
  attendees?: { self?: boolean; responseStatus?: string }[];
  extendedProperties?: { private?: Record<string, string> };
};

export type ImportItem = {
  id: string;
  title: string;
  description: string | null;
  location: string | null;
  all_day: boolean;
  start: string | null;
  end: string | null;
  day_from: string | null;
  day_to: string | null;
  html_link: string | null;
  meet_link: string | null;
};

/** Текст описания Google без разметки (там бывает HTML). */
export function plainText(html: string | undefined | null): string | null {
  if (!html) return null;
  const text = html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return text || null;
}

export function fromGoogleEvent(e: GoogleApiEvent): ImportItem | null {
  if (!e.id || e.status === "cancelled") return null;
  // Выгруженное порталом — уже есть на сетке как событие портала.
  if (e.extendedProperties?.private?.[EXPORT_MARK] || e.id.startsWith("lfp")) return null;
  if (e.eventType === "workingLocation") return null;
  if (e.attendees?.some((a) => a.self && a.responseStatus === "declined")) return null;
  const allDay = !!e.start?.date;
  let item: ImportItem;
  if (allDay) {
    const from = e.start!.date!;
    // Google: конец «весь день» — следующий день после последнего.
    const endExclusive = e.end?.date && e.end.date > from ? e.end.date : nextDay(from);
    item = {
      id: e.id,
      title: e.summary?.trim() || "(без названия)",
      description: plainText(e.description),
      location: e.location?.trim() || null,
      all_day: true,
      start: null,
      end: null,
      day_from: from,
      day_to: prevDay(endExclusive),
      html_link: e.htmlLink ?? null,
      meet_link: e.hangoutLink ?? null,
    };
  } else {
    const start = e.start?.dateTime ? new Date(e.start.dateTime) : null;
    if (!start || Number.isNaN(start.getTime())) return null;
    const endRaw = e.end?.dateTime ? new Date(e.end.dateTime) : start;
    const end = Number.isNaN(endRaw.getTime()) || endRaw < start ? start : endRaw;
    item = {
      id: e.id,
      title: e.summary?.trim() || "(без названия)",
      description: plainText(e.description),
      location: e.location?.trim() || null,
      all_day: false,
      start: start.toISOString(),
      end: end.toISOString(),
      day_from: null,
      day_to: null,
      html_link: e.htmlLink ?? null,
      meet_link: e.hangoutLink ?? null,
    };
  }
  return item;
}

function prevDay(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
}

// ---- Подключение (браузер) ----------------------------------------------------------------

/** Календарь Google человека (`cal_google_accounts.google_calendars`). */
export type GoogleCalendarInfo = {
  id: string;
  name: string;
  color: string | null;
  primary?: boolean;
  /** Календарь «LadyFitPro», куда выгружает портал. */
  own?: boolean;
  writable?: boolean;
};

/** Ответ `cal_google_get`. */
export type GoogleAccount = {
  google_email: string | null;
  import_enabled: boolean;
  import_calendar_ids: string[];
  export_enabled: boolean;
  export_target: "own" | "primary";
  export_personal: boolean;
  export_invites: boolean;
  export_shared: string[];
  google_calendars: GoogleCalendarInfo[];
  status: "ok" | "error" | "revoked";
  last_error: string | null;
  last_import_at: string | null;
  last_export_at: string | null;
  exported_count: number;
  imported_count: number;
  syncing: boolean;
  connected_at: string;
};

/** Событие Google на сетке (`cal_google_range`). */
export type GoogleOccurrence = {
  gcal_id: string;
  id: string;
  title: string;
  description: string | null;
  location: string | null;
  all_day: boolean;
  start: string;
  end: string;
  day_from: string | null;
  day_to: string | null;
  html_link: string | null;
  meet_link: string | null;
};

/** Ключ календаря Google в «что показано» (`useCalendarPrefs().hidden`). */
export const googlePrefKey = (gcalId: string) => `google:${gcalId}`;

/** Цвет календаря Google: его #rrggbb, иначе серый. */
export const googleColor = (c: string | null | undefined) =>
  c && /^#[0-9a-f]{6}$/i.test(c) ? c : "#6b7280";

/** Причина ошибки подключения из адреса возврата (`?google=…`). */
export const GOOGLE_RESULT_TEXT: Record<string, string> = {
  ok: "Google Календарь подключён. Первая синхронизация — в течение минуты.",
  denied: "Вход в Google отменён — календарь не подключён.",
  expired: "Ссылка входа устарела. Нажмите «Подключить» ещё раз.",
  no_token:
    "Google не выдал постоянный доступ. Откройте myaccount.google.com → «Безопасность» → «Сторонние приложения», уберите доступ портала и подключите заново.",
  failed: "Не удалось подключить Google Календарь. Попробуйте ещё раз.",
};
