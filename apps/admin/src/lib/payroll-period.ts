/**
 * Зарплаты: месяцы, периоды и дни выплат (правила — lib/payroll.ts). Отдельно
 * от сводки: подписи периодов рисует и скелетон страницы.
 */

/** Месяц — строка YYYY-MM; даты — YYYY-MM-DD (сравниваются как строки). */
export type MonthKey = string;

const pad = (n: number) => String(n).padStart(2, "0");

export function monthOf(dateISO: string): MonthKey {
  return dateISO.slice(0, 7);
}

export function addMonths(month: MonthKey, delta: number): MonthKey {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}

function daysInMonth(month: MonthKey): number {
  const [y, m] = month.split("-").map(Number);
  return new Date(y, m, 0).getDate();
}

export function monthBounds(month: MonthKey): { from: string; to: string } {
  return { from: `${month}-01`, to: `${month}-${pad(daysInMonth(month))}` };
}

/** Дни месяца с днём недели (0 — воскресенье) — для графика смен. */
export function monthDays(month: MonthKey): { date: string; day: number; weekday: number }[] {
  const [y, m] = month.split("-").map(Number);
  return Array.from({ length: daysInMonth(month) }, (_, i) => ({
    date: `${month}-${pad(i + 1)}`,
    day: i + 1,
    weekday: new Date(y, m - 1, i + 1).getDay(),
  }));
}

const MONTH_NAME = new Intl.DateTimeFormat("ru-RU", { month: "long" });
const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** «Октябрь» — именительный падеж (standalone в ru-RU). */
export function monthName(month: MonthKey): string {
  const [y, m] = month.split("-").map(Number);
  return capitalize(MONTH_NAME.format(new Date(y, m - 1, 1)));
}

/** «Октябрь 2026». */
export function monthLabel(month: MonthKey): string {
  return `${monthName(month)} ${month.slice(0, 4)}`;
}

/**
 * Формат оплаты тренера (trainer_pay_rates.pay_format, решение владельца
 * 2026-11-24): classic — «Классическая» (ставка за тренировку и бонус с
 * продажи), progressive — «Прогрессивная» (групповые по числу пришедших по
 * своим схемам тренера). У форматов разные дни выплат — см. PeriodKey.
 */
export type PayFormat = "classic" | "progressive";

export const PAY_FORMATS: Record<PayFormat, { label: string; tip: string }> = {
  classic: {
    label: "Классическая",
    tip: "Ставка за тренировку и бонус 5 % с продажи. Выплаты: 20-го — аванс за 1–19, 1-го — основная часть за 20–конец месяца.",
  },
  progressive: {
    label: "Прогрессивная",
    tip: "Тренеры с оплатой групповых по числу пришедших (минимум за малую группу, дальше — за каждого человека, плюс бонус за наполняемость) и администраторы со своим процентом с продаж. Выплаты: 11-го — за 26–10, 26-го — за 11–25.",
  },
};

/**
 * Период выплаты. Классическая ставка: advance — аванс 1–19, main —
 * основная 20–конец, month — весь месяц. Прогрессивная: advance — с 26-го
 * прошлого месяца по 10-е (выплата 11-го), main — 11–25 (выплата 26-го),
 * month — оба периода (26-е прошлого — 25-е).
 */
export type PeriodKey = "advance" | "main" | "month";

const ADVANCE_LAST_DAY = 19;
/** Прогрессивная ставка: дни выплат; период заканчивается накануне. */
const PROGRESSIVE_PAY_DAYS = [11, 26] as const;

const [P_FIRST, P_SECOND] = PROGRESSIVE_PAY_DAYS;

export function periodRange(
  month: MonthKey,
  period: PeriodKey,
  format: PayFormat = "classic",
): { from: string; to: string } {
  if (format === "progressive") {
    const start = `${addMonths(month, -1)}-${pad(P_SECOND)}`;
    const mid = `${month}-${pad(P_FIRST - 1)}`;
    if (period === "advance") return { from: start, to: mid };
    const end = `${month}-${pad(P_SECOND - 1)}`;
    if (period === "main") return { from: `${month}-${pad(P_FIRST)}`, to: end };
    return { from: start, to: end };
  }
  const { from, to } = monthBounds(month);
  if (period === "advance") return { from, to: `${month}-${pad(ADVANCE_LAST_DAY)}` };
  if (period === "main") return { from: `${month}-${pad(ADVANCE_LAST_DAY + 1)}`, to };
  return { from, to };
}

/** Даты, за которые нужны строки расчёта, чтобы показать любой период месяца. */
export function payrollBounds(month: MonthKey, format: PayFormat = "classic") {
  return periodRange(month, "month", format);
}

const DAY_MONTH = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "short" });
const DAY_MONTH_LONG = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long" });
const asDate = (iso: string) => new Date(`${iso}T00:00:00`);
const shortDay = (iso: string) => DAY_MONTH.format(asDate(iso)).replace(".", "");

/** «26 окт – 10 ноя», в пределах месяца — «11–25 ноя». */
export function rangeLabel(r: { from: string; to: string }): string {
  if (monthOf(r.from) === monthOf(r.to)) return `${Number(r.from.slice(8))}–${shortDay(r.to)}`;
  return `${shortDay(r.from)} – ${shortDay(r.to)}`;
}

export function periodLabel(
  month: MonthKey,
  period: PeriodKey,
  format: PayFormat = "classic",
): string {
  if (format === "progressive")
    return period === "month" ? "Оба периода" : rangeLabel(periodRange(month, period, format));
  if (period === "advance") return `Аванс 1–${ADVANCE_LAST_DAY}`;
  if (period === "main") return `Основная ${ADVANCE_LAST_DAY + 1}–${daysInMonth(month)}`;
  return "Весь месяц";
}

/** «Октябрь 1–19, 2026» — как в шапке карточки сотрудника; через месяц — «26 октября – 10 ноября 2026». */
export function periodTitle(
  month: MonthKey,
  period: PeriodKey,
  format: PayFormat = "classic",
): string {
  const { from, to } = periodRange(month, period, format);
  if (monthOf(from) !== monthOf(to))
    return `${DAY_MONTH_LONG.format(asDate(from))} – ${DAY_MONTH_LONG.format(asDate(to))} ${to.slice(0, 4)}`;
  return `${monthName(month)} ${Number(from.slice(8))}–${Number(to.slice(8))}, ${month.slice(0, 4)}`;
}

/**
 * День выплаты. Классическая: аванс — 20-го этого месяца, основная — 1-го
 * следующего. Прогрессивная: 11-го и 26-го.
 */
export function payDate(
  month: MonthKey,
  period: PeriodKey,
  format: PayFormat = "classic",
): string | null {
  if (period === "month") return null;
  if (format === "progressive") return `${month}-${pad(period === "advance" ? P_FIRST : P_SECOND)}`;
  if (period === "advance") return `${month}-${pad(ADVANCE_LAST_DAY + 1)}`;
  return `${addMonths(month, 1)}-01`;
}

/**
 * Период, который открывать по умолчанию, — ближайшая выплата. Классическая:
 * 1-го числа — основная за прошлый месяц, со 2-го по 20-е — аванс, дальше —
 * основная. Прогрессивная: по 11-е — период до 10-го, по 26-е — 11–25,
 * дальше — первый период следующего месяца (он уже идёт).
 */
export function defaultPeriod(
  todayISO: string,
  format: PayFormat = "classic",
): { month: MonthKey; period: PeriodKey } {
  const month = monthOf(todayISO);
  const day = Number(todayISO.slice(8, 10));
  if (format === "progressive") {
    if (day <= P_FIRST) return { month, period: "advance" };
    if (day <= P_SECOND) return { month, period: "main" };
    return { month: addMonths(month, 1), period: "advance" };
  }
  if (day === 1) return { month: addMonths(month, -1), period: "main" };
  return { month, period: day <= ADVANCE_LAST_DAY + 1 ? "advance" : "main" };
}

/** Части, из которых складывается период (выплаты отмечаются по ним). */
export function payoutPeriods(
  month: MonthKey,
  period: PeriodKey,
  format: PayFormat = "classic",
): { from: string; to: string }[] {
  return period === "month"
    ? [periodRange(month, "advance", format), periodRange(month, "main", format)]
    : [periodRange(month, period, format)];
}

// --- Сводка ---------------------------------------------------------------------
