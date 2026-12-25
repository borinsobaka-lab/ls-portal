/**
 * Календарь — логика без React: цвета календарей, время в поясе человека
 * для сетки (FullCalendar работает в «стенном» времени UTC, пояс считаем
 * сами), подписи повторов, напоминаний и времени события, форма события.
 */
import { PALETTE, paletteHex, type PaletteKey } from "@/lib/palette";
import { addDays, hhmm, isoDow, localDay, localTime, plural, zoned } from "@/lib/tasks/logic";
import type {
  CallProvider,
  CalColor,
  CalEvent,
  CalLevel,
  Response,
  RRule,
  RRuleFreq,
} from "./types";

/** Цвет календаря — ключ общей палитры; незнакомый — синий. */
export const calColor = (c: string | null | undefined): string =>
  paletteHex(c) ?? paletteHex("blue")!;

/**
 * Цвет события — ключ палитры портала (`cal_events.color`, список —
 * `cal_event_colors()` в базе), null — цвет календаря. `google` — ближайший
 * colorId события Google (1…11).
 */
type EventColor = { key: string; name: string; hex: string; google: string };

const GOOGLE_COLOR: Record<PaletteKey, string> = {
  green: "2",
  yellow: "5",
  orange: "6",
  red: "4",
  purple: "1",
  blue: "9",
  sky: "7",
  lime: "2",
  pink: "4",
  gray: "8",
  mint: "2",
  sand: "5",
  peach: "4",
  rose: "4",
  lilac: "1",
  indigo: "9",
  teal: "7",
  olive: "2",
  plum: "3",
  coffee: "8",
};

/** Цвета Google Календаря, которые выбирали до 2026-12-25: у старых событий остаются. */
const OLD_EVENT_COLORS: EventColor[] = [
  { key: "radicchio", name: "Радиккио", hex: "#AD1457", google: "11" },
  { key: "cherry", name: "Цветущая вишня", hex: "#D81B60", google: "11" },
  { key: "flamingo", name: "Фламинго", hex: "#E67C73", google: "4" },
  { key: "tomato", name: "Помидор", hex: "#D50000", google: "11" },
  { key: "tangerine", name: "Мандарин", hex: "#F4511E", google: "6" },
  { key: "pumpkin", name: "Тыква", hex: "#EF6C00", google: "6" },
  { key: "mango", name: "Манго", hex: "#F09300", google: "6" },
  { key: "banana", name: "Банан", hex: "#F6BF26", google: "5" },
  { key: "citron", name: "Лимон", hex: "#E4C441", google: "5" },
  { key: "avocado", name: "Авокадо", hex: "#C0CA33", google: "2" },
  { key: "pistachio", name: "Фисташка", hex: "#7CB342", google: "2" },
  { key: "basil", name: "Базилик", hex: "#0B8043", google: "10" },
  { key: "sage", name: "Шалфей", hex: "#33B679", google: "2" },
  { key: "eucalyptus", name: "Эвкалипт", hex: "#009688", google: "10" },
  { key: "peacock", name: "Павлин", hex: "#039BE5", google: "7" },
  { key: "cobalt", name: "Кобальт", hex: "#4285F4", google: "9" },
  { key: "blueberry", name: "Черника", hex: "#3F51B5", google: "9" },
  { key: "lavender", name: "Лаванда", hex: "#7986CB", google: "1" },
  { key: "wisteria", name: "Глициния", hex: "#B39DDB", google: "1" },
  { key: "grape", name: "Виноград", hex: "#8E24AA", google: "3" },
  { key: "amethyst", name: "Аметист", hex: "#9E69AF", google: "3" },
  { key: "graphite", name: "Графит", hex: "#616161", google: "8" },
  { key: "birch", name: "Берёза", hex: "#A79B8E", google: "8" },
  { key: "cocoa", name: "Какао", hex: "#795548", google: "8" },
];
const EVENT_COLOR_BY_KEY = new Map<string, EventColor>([
  ...OLD_EVENT_COLORS.map((c) => [c.key, c] as const),
  ...PALETTE.map(
    (c) => [c.key, { key: c.key, name: c.label, hex: c.hex, google: GOOGLE_COLOR[c.key] }] as const,
  ),
]);
export const eventColorOf = (key: string | null | undefined) =>
  key ? EVENT_COLOR_BY_KEY.get(key) : undefined;
/** Цвет события на сетке и в карточке: свой или цвет календаря. */
export const eventColor = (
  eventKey: string | null | undefined,
  calendarKey: string | null | undefined,
) => eventColorOf(eventKey)?.hex ?? calColor(calendarKey);

export const LEVEL_LABEL: Record<CalLevel, string> = {
  view: "Смотрит",
  edit: "Добавляет события",
  manage: "Управляет",
};

export const RESPONSE_LABEL: Record<Response, string> = {
  pending: "Не ответил(а)",
  accepted: "Придёт",
  declined: "Не придёт",
  maybe: "Возможно",
};

// ---- Время ---------------------------------------------------------------------------

/**
 * «Стенное» время момента в поясе — строка без смещения для FullCalendar
 * (`timeZone: "UTC"`): «2026-11-10T10:00:00».
 */
export function wallClock(at: string | Date, tz: string): string {
  const d = typeof at === "string" ? new Date(at) : at;
  return `${localDay(d, tz)}T${localTime(d, tz)}:00`;
}

/** Дата из FullCalendar (стенное время в полях UTC) → момент в поясе. */
export function fromWallClock(d: Date, tz: string): Date {
  const iso = d.toISOString();
  return zoned(iso.slice(0, 10), iso.slice(11, 16), tz);
}

/** День сетки FullCalendar «2026-11-10» (поля UTC). */
export const wallDay = (d: Date) => d.toISOString().slice(0, 10);

/**
 * Срок задачи, которую перетащили на сетку: место на часах — это время; день
 * целиком (месяц, строка «Весь день») — конец рабочего дня человека, а если
 * он сегодня уже прошёл — 23:59. Время в прошлом — null.
 */
export function dropDeadline(
  wall: Date,
  allDay: boolean,
  tz: string,
  workdayEnd: string,
  now = new Date(),
): Date | null {
  if (!allDay) {
    const at = fromWallClock(wall, tz);
    return at > now ? at : null;
  }
  const day = wallDay(wall);
  const end = zoned(day, hhmm(workdayEnd), tz);
  if (end > now) return end;
  const last = zoned(day, "23:59", tz);
  return last > now ? last : null;
}

const DAY_FMT = new Intl.DateTimeFormat("ru-RU", {
  weekday: "long",
  day: "numeric",
  month: "long",
});
const SHORT_FMT = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long" });

/** «вторник, 10 ноября» для дня «2026-11-10». */
function dayTitle(day: string, withWeekday = true): string {
  const [y, m, d] = day.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d, 12));
  return (withWeekday ? DAY_FMT : SHORT_FMT).format(date);
}

const MONTH_FMT = new Intl.DateTimeFormat("ru-RU", { month: "long", timeZone: "UTC" });

/**
 * Заголовок сетки — только месяц и год (решение владельца 2026-12-25):
 * «Декабрь 2026», на стыке — «Ноябрь – декабрь 2026», «Декабрь 2026 – январь
 * 2027». `dayEnd` — день после последнего показанного.
 */
export function rangeTitle(day: string, dayEnd: string): string {
  const first = new Date(`${day}T00:00:00Z`);
  const last = new Date(Date.parse(`${dayEnd}T00:00:00Z`) - 86_400_000);
  const [m1, m2] = [MONTH_FMT.format(first), MONTH_FMT.format(last)];
  const [y1, y2] = [first.getUTCFullYear(), last.getUTCFullYear()];
  if (last <= first || (m1 === m2 && y1 === y2)) return cap(`${m1} ${y1}`);
  return cap(y1 === y2 ? `${m1} – ${m2} ${y1}` : `${m1} ${y1} – ${m2} ${y2}`);
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Когда: «Вторник, 10 ноября · 10:00–11:00», «10–12 ноября, весь день»,
 * через полночь — «10 ноября, 22:00 – 11 ноября, 02:00».
 */
export function eventWhen(
  e: { start: string; end: string; all_day: boolean; day_from: string; day_to: string },
  tz: string,
): string {
  if (e.all_day) {
    if (e.day_to > e.day_from) {
      return `${dayTitle(e.day_from, false)} – ${dayTitle(e.day_to, false)}, весь день`;
    }
    return `${cap(dayTitle(e.day_from))}, весь день`;
  }
  const s = new Date(e.start);
  const f = new Date(e.end);
  const d1 = localDay(s, tz);
  const d2 = localDay(f, tz);
  if (d1 !== d2) {
    return `${dayTitle(d1, false)}, ${localTime(s, tz)} – ${dayTitle(d2, false)}, ${localTime(f, tz)}`;
  }
  const t =
    s.getTime() === f.getTime() ? localTime(s, tz) : `${localTime(s, tz)}–${localTime(f, tz)}`;
  return `${cap(dayTitle(d1))} · ${t}`;
}

// ---- Повтор --------------------------------------------------------------------------

export const WEEKDAYS = ["пн", "вт", "ср", "чт", "пт", "сб", "вс"];

/**
 * Варианты повтора — от меньшего к большему (решение владельца 2026-12-16:
 * только эти, видны сразу). «По рабочим дням» — только у старых событий с ним.
 */
export const FREQ_OPTIONS: { value: RRuleFreq | "none"; label: string; title: string }[] = [
  { value: "none", label: "Нет", title: "Не повторять" },
  { value: "daily", label: "День", title: "Каждый день" },
  { value: "weekly", label: "Неделя", title: "Каждую неделю" },
  { value: "monthly", label: "Месяц", title: "Каждый месяц" },
  { value: "yearly", label: "Год", title: "Каждый год" },
];

export const WORKDAYS_OPTION = {
  value: "workdays" as const,
  label: "Раб. дни",
  title: "По рабочим дням",
};

/** Числа месяца для «Каждый месяц»: без повторов, по порядку, только 1…31. */
export function normalizeMonthdays(days: number[]): number[] {
  return [...new Set(days.map((d) => Math.round(d)))]
    .filter((d) => d >= 1 && d <= 31)
    .sort((a, b) => a - b);
}

const UNIT: Record<Exclude<RRuleFreq, "workdays">, [string, string, string, string]> = {
  // каждый N-й: «Каждый день» / «Каждые 2 дня» / «Каждые 5 дней»
  daily: ["Каждый день", "день", "дня", "дней"],
  weekly: ["Каждую неделю", "неделю", "недели", "недель"],
  monthly: ["Каждый месяц", "месяц", "месяца", "месяцев"],
  yearly: ["Каждый год", "год", "года", "лет"],
};

/** «Каждую неделю: пн, ср до 30 ноября», «По рабочим дням». */
export function rruleText(r: RRule | null | undefined, startDay?: string): string {
  if (!r) return "";
  let text: string;
  if (r.freq === "workdays") {
    text = "По рабочим дням";
  } else {
    const n = r.interval && r.interval > 1 ? r.interval : 1;
    const [one, unit1, unit2, unit5] = UNIT[r.freq];
    text =
      n === 1
        ? one
        : `${n % 10 === 1 && n % 100 !== 11 ? "Каждый" : "Каждые"} ${n} ${plural(n, unit1, unit2, unit5)}`;
    if (r.freq === "weekly" && r.weekdays?.length) {
      text += `: ${[...r.weekdays]
        .sort()
        .map((d) => WEEKDAYS[d - 1])
        .join(", ")}`;
    }
    if (r.freq === "monthly") {
      const days = r.monthdays?.length
        ? normalizeMonthdays(r.monthdays)
        : startDay
          ? [Number(startDay.slice(8, 10))]
          : [];
      if (days.length) text += `, ${days.join(", ")}-го числа`;
    }
    if (r.freq === "yearly" && startDay) text += `, ${dayTitle(startDay, false)}`;
  }
  if (r.until) text += ` до ${dayTitle(r.until, false)}`;
  return text;
}

// ---- Напоминания ---------------------------------------------------------------------

/** Минут до начала. Весь день — до полуночи дня (−540 — в день в 9:00). */
export const REMINDERS_TIMED = [0, 5, 10, 15, 30, 60, 120, 1440, 10080];
export const REMINDERS_ALL_DAY = [-540, 900, 2340, 9540];

export function reminderLabel(m: number, allDay: boolean): string {
  if (allDay) {
    if (m < 0) {
      const mins = -m;
      return `В день события в ${String(Math.floor(mins / 60)).padStart(2, "0")}:${String(mins % 60).padStart(2, "0")}`;
    }
    const days = Math.ceil(m / 1440);
    const at = days * 1440 - m;
    const time = `${String(Math.floor(at / 60)).padStart(2, "0")}:${String(at % 60).padStart(2, "0")}`;
    if (days === 1) return `За день в ${time}`;
    if (days === 7) return `За неделю в ${time}`;
    return `За ${days} ${plural(days, "день", "дня", "дней")} в ${time}`;
  }
  if (m === 0) return "В момент начала";
  if (m < 60) return `За ${m} мин`;
  if (m % 10080 === 0) return m === 10080 ? "За неделю" : `За ${m / 10080} нед.`;
  if (m % 1440 === 0)
    return m === 1440 ? "За день" : `За ${m / 1440} ${plural(m / 1440, "день", "дня", "дней")}`;
  if (m % 60 === 0)
    return m === 60 ? "За час" : `За ${m / 60} ${plural(m / 60, "час", "часа", "часов")}`;
  return `За ${m} мин`;
}

// ---- Форма события -----------------------------------------------------------------

export type EventForm = {
  calendarId: string;
  title: string;
  allDay: boolean;
  dayFrom: string;
  timeFrom: string;
  /** Последний день — только у события на весь день. */
  dayTo: string;
  /** Длительность в минутах — у события со временем. */
  duration: number;
  freq: RRuleFreq | "none";
  interval: number;
  weekdays: number[];
  monthdays: number[];
  until: string;
  /** Markdown из редактора описания. */
  description: string;
  attendees: string[];
  reminders: number[];
  /** Ключ палитры или прежний; null — цвет календаря. */
  color: string | null;
  /** В событии есть звонок — приглашённые видят «Подключиться». */
  video: boolean;
  /** Где звонок: LadyFitPro, Zoom или Телемост. */
  callProvider: CallProvider;
};

/** Длительность по умолчанию и варианты «Срока»: шаг 15 минут, до 4 часов. */
const DEFAULT_DURATION = 60;
const DURATION_STEP = 15;
const MAX_PICK_DURATION = 240;
export function durationOptions(current?: number): number[] {
  const list = Array.from(
    { length: MAX_PICK_DURATION / DURATION_STEP },
    (_, i) => (i + 1) * DURATION_STEP,
  );
  // Старое событие длиннее или с другим шагом — его длительность тоже в списке.
  if (current && current > 0 && !list.includes(current)) list.push(current);
  return list.sort((a, b) => a - b);
}

/** «15 мин», «1 ч», «1 ч 30 мин», «2 дн 3 ч». */
export function durationLabel(m: number): string {
  if (m <= 0) return "0 мин";
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  const min = m % 60;
  return [d && `${d} дн`, h && `${h} ч`, min && `${min} мин`].filter(Boolean).join(" ");
}

/** Подпись поля «Срок»: «Вторник, 10 ноября · 11:00–12:00 (1 ч)». */
export function formWhenText(f: EventForm, tz: string): string {
  const { start, end } = formTimes(f, tz);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return "Выберите дату и время";
  const when = eventWhen(
    {
      start: start.toISOString(),
      end: end.toISOString(),
      all_day: f.allDay,
      day_from: f.dayFrom,
      day_to: f.allDay && f.dayTo >= f.dayFrom ? f.dayTo : f.dayFrom,
    },
    tz,
  );
  return f.allDay ? when : `${when} (${durationLabel(f.duration)})`;
}

const pad = (n: number) => String(n).padStart(2, "0");
function addMinutes(time: string, mins: number): { time: string; dayShift: number } {
  const [h, m] = time.split(":").map(Number);
  const total = h * 60 + m + mins;
  const dayShift = Math.floor(total / 1440);
  const t = ((total % 1440) + 1440) % 1440;
  return { time: `${pad(Math.floor(t / 60))}:${pad(t % 60)}`, dayShift };
}

/** Пустая форма: ближайший час (или выбранный в сетке промежуток). */
export function newEventForm(
  calendarId: string,
  tz: string,
  now = new Date(),
  pick?: { day: string; time?: string; endDay?: string; endTime?: string; allDay?: boolean },
): EventForm {
  let dayFrom: string;
  let timeFrom: string;
  if (pick) {
    dayFrom = pick.day;
    timeFrom = pick.time ?? "10:00";
  } else {
    const t = localTime(now, tz);
    const next = addMinutes(`${t.slice(0, 2)}:00`, 60);
    dayFrom = addDays(localDay(now, tz), next.dayShift);
    timeFrom = next.time;
  }
  const dayTo = pick?.allDay ? (pick.endDay ?? dayFrom) : dayFrom;
  let duration = DEFAULT_DURATION;
  if (pick && !pick.allDay && pick.time && pick.endTime) {
    const s = zoned(pick.day, pick.time, "UTC").getTime();
    const e = zoned(pick.endDay ?? pick.day, pick.endTime, "UTC").getTime();
    const mins = Math.round((e - s) / 60_000);
    if (mins > 0) duration = mins;
  }
  return {
    calendarId,
    title: "",
    allDay: !!pick?.allDay,
    dayFrom,
    timeFrom,
    dayTo,
    duration,
    freq: "none",
    interval: 1,
    weekdays: [isoDow(dayFrom)],
    monthdays: [Number(dayFrom.slice(8, 10))],
    until: "",
    description: "",
    attendees: [],
    reminders: pick?.allDay ? [-540] : [15],
    color: null,
    video: false,
    callProvider: "meet",
  };
}

/** Форма из события (повторение — его время). */
export function eventToForm(e: CalEvent, tz: string): EventForm {
  const s = new Date(e.occ_start);
  const f = new Date(e.occ_end);
  const dayFrom = e.all_day ? e.day_from : localDay(s, tz);
  return {
    calendarId: e.calendar.id,
    title: e.title,
    allDay: e.all_day,
    dayFrom,
    timeFrom: e.all_day ? "10:00" : localTime(s, tz),
    dayTo: e.all_day ? e.day_to : dayFrom,
    duration: e.all_day
      ? DEFAULT_DURATION
      : Math.max(0, Math.round((f.getTime() - s.getTime()) / 60_000)),
    freq: e.rrule?.freq ?? "none",
    interval: e.rrule?.interval ?? 1,
    weekdays: e.rrule?.weekdays?.length ? e.rrule.weekdays : [isoDow(dayFrom)],
    monthdays: e.rrule?.monthdays?.length
      ? normalizeMonthdays(e.rrule.monthdays)
      : [Number((e.rrule ? e.day_from : dayFrom).slice(8, 10))],
    until: e.rrule?.until ?? "",
    description: e.description ?? "",
    attendees: e.attendees.map((a) => a.user_id),
    reminders: e.my_reminders ?? e.reminders,
    color: eventColorOf(e.color) ? e.color : null,
    video: e.video,
    callProvider: e.call_provider ?? "meet",
  };
}

/** Начало и конец формы как моменты (весь день — полночь в поясе и после последнего дня). */
function formTimes(f: EventForm, tz: string): { start: Date; end: Date } {
  if (f.allDay) {
    const to = f.dayTo < f.dayFrom ? f.dayFrom : f.dayTo;
    return { start: zoned(f.dayFrom, "00:00", tz), end: zoned(addDays(to, 1), "00:00", tz) };
  }
  const start = zoned(f.dayFrom, f.timeFrom, tz);
  return { start, end: new Date(start.getTime() + Math.max(0, f.duration) * 60_000) };
}

function formRRule(f: EventForm): RRule | null {
  if (f.freq === "none") return null;
  const r: RRule = { freq: f.freq };
  if (f.freq !== "workdays" && f.interval > 1) r.interval = Math.min(99, Math.round(f.interval));
  if (f.freq === "weekly") r.weekdays = [...new Set(f.weekdays)].sort();
  if (f.freq === "monthly") r.monthdays = normalizeMonthdays(f.monthdays);
  if (f.until) r.until = f.until;
  return r;
}

/** Проверка формы: текст ошибки или null. */
export function formProblem(f: EventForm, tz: string): string | null {
  if (!f.title.trim()) return "Напишите название";
  if (!f.dayFrom || (!f.allDay && !f.timeFrom)) return "Укажите дату и время";
  const { start, end } = formTimes(f, tz);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return "Укажите дату и время";
  if (end < start) return "Окончание раньше начала";
  if (!f.allDay && f.duration <= 0) return "Выберите длительность";
  if (f.freq === "weekly" && f.weekdays.length === 0) return "Выберите дни недели";
  if (f.freq === "monthly" && normalizeMonthdays(f.monthdays).length === 0)
    return "Выберите числа месяца";
  if (f.until && f.until < f.dayFrom) return "Повтор заканчивается раньше начала";
  return null;
}

/**
 * Данные для cal_event_save. `series` — правка всей серии из повторения:
 * время серии сдвигается на столько же, на сколько сдвинули повторение
 * (серия начинается раньше этого повторения).
 */
export function formPayload(
  f: EventForm,
  tz: string,
  base?: { occStart: string; occEnd: string; seriesStart: string; seriesEnd: string },
): Record<string, unknown> {
  const { start, end } = formTimes(f, tz);
  let startsAt = start.toISOString();
  let endsAt = end.toISOString();
  if (base) {
    const shiftStart = start.getTime() - new Date(base.occStart).getTime();
    const shiftEnd = end.getTime() - new Date(base.occEnd).getTime();
    startsAt = new Date(new Date(base.seriesStart).getTime() + shiftStart).toISOString();
    endsAt = new Date(new Date(base.seriesEnd).getTime() + shiftEnd).toISOString();
  }
  return {
    calendar_id: f.calendarId,
    title: f.title.trim(),
    all_day: f.allDay,
    starts_at: startsAt,
    ends_at: endsAt,
    tz,
    rrule: formRRule(f),
    // «Место» больше не заполняют (решение владельца 2026-12-17) — старое стираем при правке.
    location: "",
    description: f.description.trim(),
    video: f.video,
    call_provider: f.callProvider,
    color: f.color,
    attendees: f.attendees,
    reminders: f.reminders,
  };
}

// ---- Ошибки --------------------------------------------------------------------------

const ERRORS: Record<string, string> = {
  cal_forbidden: "Нет прав на это действие в календаре",
  cal_delete_forbidden: "Удалить событие может только его организатор",
  cal_not_found: "Событие не найдено — возможно, его удалили",
  cal_not_attendee: "Вы не участник этой встречи",
  cal_title_required: "Напишите название",
  cal_name_required: "Напишите название календаря",
  cal_end_before_start: "Окончание раньше начала",
  cal_rrule_invalid: "Проверьте настройки повтора",
  cal_reminders_invalid: "Не больше 5 напоминаний",
  cal_occurrence_not_found: "Этого повторения уже нет — обновите календарь",
  cal_access_forbidden: "Открыть календарь всей компании или этому подразделению вы не можете",
  cal_access_invalid: "Проверьте, кому открыт календарь",
  cal_personal_delete: "Личный календарь не удаляется",
  cal_google_not_connected: "Google Календарь не подключён",
  cal_google_disabled: "Интеграция с Google не настроена на сервере портала",
  cal_zoom_not_connected: "Сначала войдите в свой Zoom или выберите LadyFitPro",
  cal_zoom_disabled: "Zoom не настроен на сервере портала",
  cal_zoom_pending: "Встреча в Zoom ещё создаётся — попробуйте через минуту",
  cal_telemost_not_connected: "Сначала войдите в свой Яндекс Телемост или выберите LadyFitPro",
  cal_telemost_disabled: "Телемост не настроен на сервере портала",
  cal_telemost_pending: "Ссылка Телемоста ещё создаётся — попробуйте через минуту",
  cal_invalid: "Проверьте данные события",
  cal_call_off: "В этом событии звонок выключен",
  chat_call_disabled: "Видеозвонки не настроены на сервере",
};

export function calErrorText(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e ?? "");
  const key = Object.keys(ERRORS).find((k) => msg.includes(k));
  return key ? ERRORS[key] : msg || "Не получилось";
}

/** Где идёт звонок события. */
export const CALL_PROVIDER_LABEL: Record<CallProvider, string> = {
  meet: "LadyFitPro",
  zoom: "Zoom",
  telemost: "Телемост",
};

/** «Звонок в …» — заголовок карточки события и сообщения о встрече. */
export const callTitle = (p: CallProvider) =>
  `Звонок в ${p === "telemost" ? "Телемосте" : CALL_PROVIDER_LABEL[p]}`;
