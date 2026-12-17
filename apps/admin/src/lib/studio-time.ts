/**
 * Время клуба (решение владельца 2026-12-17: клубы сети — в разных часовых
 * поясах России). У клуба свой пояс `studios.timezone` (IANA, по умолчанию
 * Москва); расписание, «сегодня», сроки показываются и вводятся по нему, где
 * бы ни находился сотрудник. В базе — те же правила (`studio_tz`,
 * `studio_today`, db/migrations/2026-12-17_zzzzz_club_41_studio_timezone.sql).
 *
 * «Настенное» время (wall): Date, у которого локальные поля браузера
 * (getHours, getDate…) равны часам и дате клуба. Так сетка расписания и поля
 * формы работают с обычными Date, а в базу уходит настоящий момент —
 * `fromWall`.
 */

export const DEFAULT_TIME_ZONE = "Europe/Moscow";

/** Часовые пояса России — выбор в «Клубах» (IANA, подпись — город и UTC). */
export const RUSSIAN_TIME_ZONES: { value: string; label: string }[] = [
  { value: "Europe/Kaliningrad", label: "Калининград (UTC+2)" },
  { value: "Europe/Moscow", label: "Москва (UTC+3)" },
  { value: "Europe/Samara", label: "Самара (UTC+4)" },
  { value: "Asia/Yekaterinburg", label: "Екатеринбург (UTC+5)" },
  { value: "Asia/Omsk", label: "Омск (UTC+6)" },
  { value: "Asia/Novosibirsk", label: "Новосибирск (UTC+7)" },
  { value: "Asia/Krasnoyarsk", label: "Красноярск (UTC+7)" },
  { value: "Asia/Irkutsk", label: "Иркутск (UTC+8)" },
  { value: "Asia/Yakutsk", label: "Якутск (UTC+9)" },
  { value: "Asia/Vladivostok", label: "Владивосток (UTC+10)" },
  { value: "Asia/Magadan", label: "Магадан (UTC+11)" },
  { value: "Asia/Kamchatka", label: "Камчатка (UTC+12)" },
];

/** Подпись пояса: город из списка, иначе сам идентификатор. */
export function timeZoneLabel(tz: string | null | undefined): string {
  const zone = tz || DEFAULT_TIME_ZONE;
  return RUSSIAN_TIME_ZONES.find((z) => z.value === zone)?.label ?? zone;
}

/** Пояс клуба; нет клуба или пояса — Москва. */
export function studioTimeZone(studio: { timezone?: string | null } | null | undefined): string {
  const tz = studio?.timezone;
  return tz && isTimeZone(tz) ? tz : DEFAULT_TIME_ZONE;
}

const valid = new Map<string, boolean>();

/** Браузер знает такой пояс. */
export function isTimeZone(tz: string): boolean {
  let ok = valid.get(tz);
  if (ok === undefined) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: tz });
      ok = true;
    } catch {
      ok = false;
    }
    valid.set(tz, ok);
  }
  return ok;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function partsFormatter(tz: string) {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(tz, f);
  }
  return f;
}

type Parts = { y: number; m: number; d: number; h: number; mi: number; s: number };

function zonedParts(ms: number, tz: string): Parts {
  const out: Record<string, number> = {};
  for (const p of partsFormatter(tz).formatToParts(new Date(ms))) {
    if (p.type !== "literal") out[p.type] = Number(p.value);
  }
  return { y: out.year, m: out.month, d: out.day, h: out.hour, mi: out.minute, s: out.second };
}

function toMs(at: string | number | Date): number {
  return at instanceof Date ? at.getTime() : typeof at === "number" ? at : new Date(at).getTime();
}

/** Смещение пояса от UTC в миллисекундах в момент `ms`. */
function offsetMs(ms: number, tz: string): number {
  const p = zonedParts(ms, tz);
  const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** Момент → «настенный» Date клуба (локальные поля = часы клуба). */
export function toWall(at: string | number | Date, tz: string): Date {
  const ms = toMs(at);
  const p = zonedParts(ms, tz);
  return new Date(p.y, p.m - 1, p.d, p.h, p.mi, p.s, ms % 1000 < 0 ? 0 : ms % 1000);
}

/** «Настенный» Date клуба → настоящий момент (Date). */
export function fromWallDate(wall: Date, tz: string): Date {
  const guess = Date.UTC(
    wall.getFullYear(),
    wall.getMonth(),
    wall.getDate(),
    wall.getHours(),
    wall.getMinutes(),
    wall.getSeconds(),
    wall.getMilliseconds(),
  );
  let ms = guess - offsetMs(guess, tz);
  // Переход на летнее время между догадкой и ответом — второй проход.
  const again = guess - offsetMs(ms, tz);
  if (again !== ms) ms = again;
  return new Date(ms);
}

/** «Настенный» Date клуба → ISO для базы. */
export function fromWall(wall: Date, tz: string): string {
  return fromWallDate(wall, tz).toISOString();
}

/** Сейчас по часам клуба. */
export function wallNow(tz: string): Date {
  return toWall(Date.now(), tz);
}

function pad(n: number) {
  return n.toString().padStart(2, "0");
}

/** Дата клуба YYYY-MM-DD для момента. */
export function studioDate(at: string | number | Date, tz: string): string {
  const p = zonedParts(toMs(at), tz);
  return `${p.y}-${pad(p.m)}-${pad(p.d)}`;
}

/** «Сегодня» клуба YYYY-MM-DD. */
export function studioToday(tz: string): string {
  return studioDate(Date.now(), tz);
}

/** Время клуба «09:30». */
export function studioTime(at: string | number | Date, tz: string): string {
  const p = zonedParts(toMs(at), tz);
  return `${pad(p.h)}:${pad(p.mi)}`;
}

/** Минуты от полуночи по часам клуба. */
export function studioMinutes(at: string | number | Date, tz: string): number {
  const p = zonedParts(toMs(at), tz);
  return p.h * 60 + p.mi;
}

/** Пояс клуба отличается от пояса браузера сейчас — стоит подписать время. */
export function differsFromBrowser(tz: string): boolean {
  const now = Date.now();
  return offsetMs(now, tz) !== -new Date(now).getTimezoneOffset() * 60_000;
}

/** Короткая подпись «по времени клуба, UTC+10». */
export function utcOffsetLabel(tz: string, at: number = Date.now()): string {
  const minutes = Math.round(offsetMs(at, tz) / 60_000);
  const sign = minutes < 0 ? "−" : "+";
  const abs = Math.abs(minutes);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return `UTC${sign}${h}${m ? `:${pad(m)}` : ""}`;
}
