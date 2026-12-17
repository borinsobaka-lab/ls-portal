import { INTL_LOCALE } from "./locales";

/** Даты, время и числа по-русски: t.date(d, {…}), t.time(d), t.number(n). */

function toDate(value: Date | string | number) {
  return value instanceof Date ? value : new Date(value);
}

export function formatDate(
  value: Date | string | number,
  options: Intl.DateTimeFormatOptions,
): string {
  return toDate(value).toLocaleDateString(INTL_LOCALE, options);
}

/** Время «19:00». */
export function formatTime(
  value: Date | string | number,
  options: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit" },
): string {
  return toDate(value).toLocaleTimeString(INTL_LOCALE, options);
}

const numberFormats = new Map<string, Intl.NumberFormat>();
export function formatNumber(value: number, options?: Intl.NumberFormatOptions): string {
  const key = JSON.stringify(options ?? {});
  let f = numberFormats.get(key);
  if (!f) {
    f = new Intl.NumberFormat(INTL_LOCALE, options);
    numberFormats.set(key, f);
  }
  return f.format(value);
}
