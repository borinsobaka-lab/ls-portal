/**
 * Время студии (решение владельца 2026-12-17: клубы сети — в разных часовых
 * поясах России). Расписание, «сегодня» и сроки приложение показывает по
 * часам студии (`studios.timezone`, по умолчанию Москва), а не телефона: где
 * бы ни был клиент, занятие в 19:00 — это 19:00 студии. База считает так же
 * (`studio_tz` / `studio_today`, db/migrations/2026-12-17_zzzzz_club_41_studio_timezone.sql).
 * Копия ядра — apps/admin/src/lib/studio-time.ts (менять вместе).
 *
 * «Настенное» время (wall): Date, у которого локальные поля телефона
 * (getHours, getDate…) равны часам и дате студии. Так дни расписания,
 * группировка и t.time / t.date работают с обычными Date.
 *
 * Пояс приложения — смотримой студии (`useSyncAppTimeZone` в AppShell);
 * компоненты берут его `useAppTimeZone()`, вне React — `appTimeZone()`.
 */
import { useSyncExternalStore } from "react";

export const DEFAULT_TIME_ZONE = "Europe/Moscow";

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

/** Пояс студии; нет студии или пояса — Москва. */
export function studioTimeZone(studio: { timezone?: string | null } | null | undefined): string {
  const tz = studio?.timezone;
  return tz && isTimeZone(tz) ? tz : DEFAULT_TIME_ZONE;
}

let current = DEFAULT_TIME_ZONE;
const listeners = new Set<() => void>();

/** Пояс приложения сейчас (смотримая студия). */
export function appTimeZone(): string {
  return current;
}

/** Поставить пояс приложения — зовёт `useSyncAppTimeZone`. */
export function setAppTimeZone(tz: string | null | undefined) {
  const next = tz && isTimeZone(tz) ? tz : DEFAULT_TIME_ZONE;
  if (next === current) return;
  current = next;
  for (const l of listeners) l();
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** Пояс приложения с перерисовкой при смене студии. */
export function useAppTimeZone(): string {
  return useSyncExternalStore(subscribe, appTimeZone, () => DEFAULT_TIME_ZONE);
}

/** Момент → «настенный» Date студии (пояс приложения по умолчанию). */
export function clubWall(at: string | number | Date, tz: string = current): Date {
  return toWall(at, tz);
}

/** Сегодня студии YYYY-MM-DD (пояс приложения по умолчанию). */
export function clubToday(tz: string = current, now: number = Date.now()): string {
  return studioDate(now, tz);
}

/** День студии YYYY-MM-DD для момента. */
export function clubDay(at: string | number | Date, tz: string = current): string {
  return studioDate(at, tz);
}
