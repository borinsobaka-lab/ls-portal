import { z } from "zod/v4";

import { CALL_PROVIDER_LABEL, callTitle, reminderLabel, rruleText } from "@/lib/calendar/logic";
import type {
  CalAccessRow,
  CalEvent,
  CalSourceOptions,
  Response,
  RRule,
} from "@/lib/calendar/types";
import { addDays, isoDow, localDay, zoned } from "@/lib/tasks/logic";

import { zonedIso, zonedWeekday } from "../time";
import { ToolError, zId, type ToolContext } from "../tool";

/**
 * «Календарь» — общее для инструментов чтения и записи: время (событие на
 * весь день — даты, со временем — моменты), вид события для модели, повтор,
 * напоминания, «кому открыт» общий календарь.
 */

// ---------------------------------------------------------------- время

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;

export const isDate = (v: string) => DATE.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
const isMoment = (v: string) => MOMENT.test(v) && !Number.isNaN(Date.parse(v));

/** Дата или момент: событие на весь день задают датами, со временем — моментами. */
export const zWhen = (what: string) =>
  z
    .string()
    .refine((v) => isDate(v) || isMoment(v), {
      message:
        "нужна дата ГГГГ-ММ-ДД или момент ISO 8601 со смещением, например 2026-12-25T10:00:00+03:00",
    })
    .describe(what);

/** Момент повторения серии — строго момент со смещением. */
export const zOccurrence = (what: string) =>
  z
    .string()
    .refine(isMoment, {
      message: "нужен момент ISO 8601 со смещением — поле occurrence из calendar_events",
    })
    .describe(
      `${what} — поле occurrence из calendar_events или calendar_event_get (момент начала повторения)`,
    );

export const zEventId = zId("id события — поле event_id из calendar_events или calendar_invites");

/** Последний день периода [from, to) в поясе — слои по дням не должны захватывать день после. */
export const lastDayOf = (to: string, tz: string) => localDay(new Date(Date.parse(to) - 1), tz);

/** Выполнить по очереди не больше `limit` задач сразу. */
export async function pooled<T, R>(
  items: readonly T[],
  limit: number,
  run: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await run(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** «Сегодня» в поясе. */
export const todayIn = (tz: string) => localDay(new Date(), tz);

/** Полночь дня в поясе — моментом ISO. */
export const dayStart = (day: string, tz: string) => zoned(day, "00:00", tz).toISOString();

export const PERIODS = [
  "today",
  "tomorrow",
  "week",
  "next_week",
  "month",
  "next_7_days",
  "next_30_days",
] as const;
export type Period = (typeof PERIODS)[number];

/** Границы периода в поясе сотрудника: [from, to) моментами ISO. */
export function resolveRange(
  a: { period?: Period; from?: string; to?: string },
  tz: string,
): { from: string; to: string } {
  if (a.from || a.to) {
    if (!a.from) throw new ToolError("Вместе с to передайте from — начало периода");
    const from = isDate(a.from) ? dayStart(a.from, tz) : new Date(a.from).toISOString();
    let to: string;
    if (!a.to) {
      to = isDate(a.from)
        ? dayStart(addDays(a.from, 1), tz)
        : new Date(Date.parse(a.from) + 86_400_000).toISOString();
    } else {
      // Дата «по» — включительно: до полуночи следующего дня.
      to = isDate(a.to) ? dayStart(addDays(a.to, 1), tz) : new Date(a.to).toISOString();
    }
    if (Date.parse(to) <= Date.parse(from)) throw new ToolError("Конец периода раньше начала");
    if (Date.parse(to) - Date.parse(from) > 400 * 86_400_000)
      throw new ToolError("Период — не больше 400 дней");
    return { from, to };
  }
  const today = todayIn(tz);
  const monday = addDays(today, 1 - isoDow(today));
  const span = (day: string, days: number) => ({
    from: dayStart(day, tz),
    to: dayStart(addDays(day, days), tz),
  });
  switch (a.period ?? "today") {
    case "tomorrow":
      return span(addDays(today, 1), 1);
    case "week":
      return span(monday, 7);
    case "next_week":
      return span(addDays(monday, 7), 7);
    case "month": {
      const first = `${today.slice(0, 7)}-01`;
      const [y, m] = today.split("-").map(Number);
      const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
      return { from: dayStart(first, tz), to: dayStart(next, tz) };
    }
    case "next_7_days":
      return span(today, 7);
    case "next_30_days":
      return span(today, 30);
    default:
      return span(today, 1);
  }
}

/** Время события для модели: весь день — даты (в поясе события), иначе моменты в поясе сотрудника. */
export function whenView(
  e: { all_day: boolean; start: string; end: string; day_from: string; day_to: string },
  tz: string,
) {
  if (e.all_day) {
    return {
      all_day: true,
      date: e.day_from,
      date_to: e.day_to > e.day_from ? e.day_to : undefined,
      weekday: zonedWeekday(new Date(`${e.day_from}T12:00:00Z`), "UTC"),
    };
  }
  return {
    start: zonedIso(e.start, tz),
    end: e.end === e.start ? undefined : zonedIso(e.end, tz),
    weekday: zonedWeekday(new Date(e.start), tz),
  };
}

/** Ссылка на карточку события (как `cal_url` в базе). */
export function eventUrl(ctx: ToolContext, id: string, occ?: string | null) {
  const at = occ ? `&at=${new Date(occ).toISOString().slice(0, 19)}Z` : "";
  return ctx.link(`/calendar?event=${id}${at}`);
}

// ---------------------------------------------------------------- подписи

export const RESPONSE_TEXT: Record<Response, string> = {
  pending: "не ответил(а)",
  accepted: "придёт",
  declined: "не придёт",
  maybe: "возможно",
};

export const LEVEL_HELP =
  "Уровни: view — смотрит, edit — добавляет и правит события, manage — управляет календарём (название, кому открыт, удаление).";

export const person = (id: string | null | undefined, names: Record<string, string>) =>
  id ? { id, name: names[id] ?? "Сотрудник" } : undefined;

/** Начало текста без разметки — для списков. */
export function clipText(text: string | null | undefined, max: number): string | undefined {
  const t = (text ?? "").trim();
  if (!t) return undefined;
  return t.length > max ? `${t.slice(0, max).trimEnd()}…` : t;
}

// ---------------------------------------------------------------- повтор и напоминания

export const zRepeat = z
  .object({
    freq: z
      .enum(["daily", "weekly", "monthly", "yearly"])
      .describe("Как часто: daily — день, weekly — неделя, monthly — месяц, yearly — год"),
    interval: z
      .number()
      .int()
      .min(1)
      .max(99)
      .optional()
      .describe("Каждые N дней / недель / месяцев / лет (по умолчанию 1)"),
    weekdays: z
      .array(z.number().int().min(1).max(7))
      .min(1)
      .max(7)
      .optional()
      .describe(
        "Для weekly — дни недели: 1 — понедельник … 7 — воскресенье (по умолчанию день недели начала)",
      ),
    monthdays: z
      .array(z.number().int().min(1).max(31))
      .min(1)
      .max(31)
      .optional()
      .describe(
        "Для monthly — числа месяца 1…31 (числа нет в месяце — последний день; по умолчанию число начала)",
      ),
    until: z
      .string()
      .regex(DATE, "нужна дата ГГГГ-ММ-ДД")
      .optional()
      .describe("Последний день повторов, ГГГГ-ММ-ДД (без него — бессрочно)"),
  })
  .describe("Повтор события");
export type RepeatInput = z.infer<typeof zRepeat>;

/** Повтор для базы; weekly без дней — день недели начала (как форма портала). */
export function repeatToRule(r: RepeatInput, startDay: string): RRule {
  const rule: RRule = { freq: r.freq };
  if (r.interval && r.interval > 1) rule.interval = r.interval;
  if (r.freq === "weekly") {
    rule.weekdays = [...new Set(r.weekdays?.length ? r.weekdays : [isoDow(startDay)])].sort();
  } else if (r.weekdays?.length) {
    throw new ToolError("weekdays задают только для freq = weekly");
  }
  if (r.monthdays?.length) {
    if (r.freq !== "monthly") throw new ToolError("monthdays задают только для freq = monthly");
    rule.monthdays = [...new Set(r.monthdays)].sort((a, b) => a - b);
  }
  if (r.until) rule.until = r.until;
  return rule;
}

export const zReminders = z
  .array(z.number().int().min(-1440).max(10080))
  .max(5)
  .describe(
    "Напоминания, до 5: за сколько минут до начала (0 — в момент начала, 15, 60, 1440 — за день). У события на весь день — минут до полуночи его дня, отрицательное — после: -540 — в день события в 9:00, 900 — накануне в 9:00",
  );

export const remindersView = (minutes: number[] | null | undefined, allDay: boolean) =>
  (minutes ?? []).map((m) => ({ minutes: m, text: reminderLabel(m, allDay) }));

// ---------------------------------------------------------------- событие

/** Событие по id (и повторению серии); нет доступа — отказ базы. */
export const loadEvent = (ctx: ToolContext, id: string, occ?: string | null) =>
  ctx.rpc<CalEvent>("cal_event_get", { p_id: id, p_occ: occ ?? null });

/** Повторение серии, которое назвал агент, должно существовать: база молча вернула бы первое. */
export function requireOccurrence(e: CalEvent, occurrence: string | undefined) {
  if (e.rrule && occurrence && Date.parse(e.occ_start) !== Date.parse(occurrence)) {
    throw new ToolError(
      "У события нет повторения в этот момент — возьмите occurrence из calendar_events",
    );
  }
}

/** Сколько у серии изменённых и отменённых повторений (их сбросит смена времени серии). */
export const seriesChanges = (ctx: ToolContext, id: string) =>
  ctx.rpc<{ changed: number; cancelled: number }>("cal_event_series_changes", { p_id: id });

const stable = (v: unknown): string =>
  v && typeof v === "object" && !Array.isArray(v)
    ? `{${Object.entries(v)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, x]) => `${k}:${stable(x)}`)
        .join(",")}}`
    : JSON.stringify(v ?? null);

/**
 * Сбросит ли правка серии её отдельные повторения — как решает `cal_event_save`:
 * изменились начало, конец, «весь день», пояс или правило повтора.
 */
export function seriesTimeChanged(
  e: Pick<CalEvent, "rrule" | "starts_at" | "ends_at" | "all_day" | "tz">,
  p: Record<string, unknown>,
): boolean {
  if (!e.rrule) return false;
  const moment = (key: "starts_at" | "ends_at") =>
    typeof p[key] === "string" && Date.parse(p[key]) !== Date.parse(e[key]);
  return (
    moment("starts_at") ||
    moment("ends_at") ||
    (typeof p.all_day === "boolean" && p.all_day !== e.all_day) ||
    (typeof p.tz === "string" && p.tz !== e.tz) ||
    ("rrule" in p && stable(p.rrule) !== stable(e.rrule))
  );
}

/** Звонок в Zoom или Телемосте словами: ссылка или почему её ещё нет. */
function externalCall(e: CalEvent): string {
  const m = e.call_provider === "telemost" ? e.telemost : e.zoom;
  const where = callTitle(e.call_provider).replace("Звонок", "звонок");
  if (m?.url) return `${where}: ${m.url}`;
  return m?.state === "disconnected"
    ? `${where} — ссылки нет: ${CALL_PROVIDER_LABEL[e.call_provider]} организатора звонка отключён`
    : `${where} — ссылка создаётся, появится в течение минуты`;
}

/** Карточка события для модели. */
export async function eventView(ctx: ToolContext, e: CalEvent) {
  const [names, tz] = await Promise.all([
    ctx.people([e.organizer_id, ...e.attendees.map((a) => a.user_id)]),
    ctx.timeZone(),
  ]);
  const series = !!e.rrule;
  const occ = series ? e.occ_start : null;
  return {
    event_id: e.id,
    title: e.title,
    ...whenView(
      {
        all_day: e.all_day,
        start: e.occ_start,
        end: e.occ_end,
        day_from: e.day_from,
        day_to: e.day_to,
      },
      tz,
    ),
    occurrence: occ ? zonedIso(occ, tz) : undefined,
    timezone: e.tz !== tz ? e.tz : undefined,
    // Календарь сотруднику не открыт — событие он видит как приглашённый.
    calendar: e.calendar.visible
      ? { id: e.calendar.id, name: e.calendar.name }
      : { name: "календарь организатора (сотруднику не открыт, он приглашён)" },
    repeat: series
      ? {
          ...e.rrule,
          text: rruleText(e.rrule, localDay(new Date(e.starts_at), e.tz)),
          series_start: e.all_day
            ? localDay(new Date(e.starts_at), e.tz)
            : zonedIso(e.starts_at, tz),
        }
      : undefined,
    // Изменённое повторение серии — отдельное событие со ссылкой на серию.
    changed_occurrence_of: e.series_id
      ? { series_event_id: e.series_id, original_start: zonedIso(e.original_start, tz) }
      : undefined,
    description: e.description,
    location: e.location,
    call: !e.video
      ? undefined
      : e.call_provider === "meet"
        ? "звонок LadyFitPro — подключаются в портале"
        : externalCall(e),
    color: e.color,
    organizer: person(e.organizer_id, names),
    attendees: e.attendees.map((a) => ({
      id: a.user_id,
      name: names[a.user_id] ?? "Сотрудник",
      response: RESPONSE_TEXT[a.response] ?? a.response,
    })),
    my_response: e.my_response ? (RESPONSE_TEXT[e.my_response] ?? e.my_response) : undefined,
    reminders: remindersView(e.reminders, e.all_day),
    my_reminders:
      e.my_reminders && e.my_reminders.join() !== (e.reminders ?? []).join()
        ? remindersView(e.my_reminders, e.all_day)
        : undefined,
    can_edit: e.can_edit,
    can_delete: e.can_delete,
    created_at: zonedIso(e.created_at, tz),
    url: eventUrl(ctx, e.id, occ),
  };
}

/**
 * Новое время события для `cal_event_save`. `base` — событие (или повторение
 * серии), которое правят; без него — новое событие. Начало без конца
 * сохраняет длительность; дата — событие на весь день, момент — со временем.
 */
export function timesPatch(
  a: { start?: string; end?: string; timezone?: string },
  tz: string,
  base?: Pick<CalEvent, "all_day" | "occ_start" | "occ_end" | "day_from" | "day_to">,
): { patch: Record<string, unknown>; startDay: string; allDay: boolean } {
  const given = a.start ?? a.end;
  if (a.start && a.end && isDate(a.start) !== isDate(a.end)) {
    throw new ToolError(
      "start и end — одного вида: обе даты (событие на весь день) или оба момента со смещением",
    );
  }
  if (!base && !a.start) throw new ToolError("Нужно начало события — start");
  const allDay = given ? isDate(given) : !!base?.all_day;
  if (base && !a.start && a.end && allDay !== base.all_day) {
    throw new ToolError(
      "Чтобы сменить «весь день» на время (или обратно), передайте и start, и end",
    );
  }

  if (allDay) {
    const from = a.start ?? base?.day_from ?? "";
    const span =
      base?.all_day && a.start
        ? Math.round(
            (Date.parse(`${base.day_to}T00:00:00Z`) - Date.parse(`${base.day_from}T00:00:00Z`)) /
              86_400_000,
          )
        : 0;
    const to = a.end ?? (a.start ? addDays(from, span) : (base?.day_to ?? from));
    if (to < from) throw new ToolError("Окончание раньше начала");
    // Пояс или время не меняли — в базу ничего не шлём.
    if (base && !given && !a.timezone) return { patch: {}, startDay: from, allDay };
    return {
      patch: {
        all_day: true,
        starts_at: dayStart(from, tz),
        ends_at: dayStart(addDays(to, 1), tz),
      },
      startDay: from,
      allDay,
    };
  }

  const start = a.start ? new Date(a.start) : new Date(base?.occ_start ?? "");
  const startDay = localDay(start, tz);
  if (base && !given) return { patch: {}, startDay, allDay };
  const duration =
    base && !base.all_day ? Date.parse(base.occ_end) - Date.parse(base.occ_start) : 60 * 60_000;
  const end = a.end
    ? new Date(a.end)
    : a.start
      ? new Date(start.getTime() + duration)
      : new Date(base?.occ_end ?? "");
  if (end.getTime() < start.getTime()) throw new ToolError("Окончание раньше начала");
  return {
    patch: { all_day: false, starts_at: start.toISOString(), ends_at: end.toISOString() },
    startDay,
    allDay,
  };
}

// ---------------------------------------------------------------- «кому открыт»

type Unit = { id: string; parent_id: string | null; name: string };

/** Подразделения компании: id → название. */
export async function loadUnits(ctx: ToolContext): Promise<Map<string, Unit>> {
  const rows = (await ctx.rpc<Unit[] | null>("company_structure")) ?? [];
  return new Map(rows.map((u) => [u.id, u]));
}

export const zAccess = z
  .array(
    z.object({
      subject: z
        .enum(["company", "unit", "project", "person"])
        .describe(
          "Кому: company — вся компания, unit — подразделение, project — участники проекта, person — сотрудник",
        ),
      id: zId(
        "id подразделения, проекта или сотрудника (не нужен для company): подразделения и проекты — calendar_access_options, сотрудник — people_find",
      ).optional(),
      level: z.enum(["view", "edit", "manage"]).default("view").describe("Уровень доступа"),
      heads_only: z
        .boolean()
        .optional()
        .describe("Для unit: только руководителям и заместителям (по умолчанию — всем)"),
      with_subunits: z
        .boolean()
        .optional()
        .describe("Для unit: вместе с подразделениями ниже (по умолчанию — да)"),
    }),
  )
  .max(50);
export type AccessInput = z.infer<typeof zAccess>;

/** «Кому открыт» для `cal_calendar_save`. */
export function accessToRows(access: AccessInput) {
  return access.map((r) => {
    switch (r.subject) {
      case "company":
        return { subject: "all", level: r.level };
      case "unit":
        return {
          subject: "unit",
          unit_id: r.id ?? null,
          unit_scope: r.heads_only ? "heads" : "all",
          with_subunits: r.with_subunits ?? true,
          level: r.level,
        };
      case "project":
        return { subject: "project", project_id: r.id ?? null, level: r.level };
      default:
        return { subject: "user", user_id: r.id ?? null, level: r.level };
    }
  });
}

/** «Кому открыт» из базы — в том же виде, в каком его принимает запись. */
export async function accessView(ctx: ToolContext, rows: CalAccessRow[]) {
  const needUnits = rows.some((r) => r.subject === "unit");
  const needProjects = rows.some((r) => r.subject === "project");
  const [names, units, options] = await Promise.all([
    ctx.people(rows.map((r) => r.user_id)),
    needUnits ? loadUnits(ctx) : null,
    needProjects ? ctx.rpc<CalSourceOptions>("cal_source_options") : null,
  ]);
  const projects = new Map((options?.projects ?? []).map((p) => [p.id, p.title]));
  return rows.map((r) => {
    if (r.subject === "all") return { subject: "company", name: "Вся компания", level: r.level };
    if (r.subject === "unit") {
      return {
        subject: "unit",
        id: r.unit_id,
        name: units?.get(r.unit_id ?? "")?.name,
        level: r.level,
        heads_only: r.unit_scope === "heads" ? true : undefined,
        with_subunits: r.with_subunits ?? true,
      };
    }
    if (r.subject === "project") {
      return {
        subject: "project",
        id: r.project_id,
        name: projects.get(r.project_id ?? ""),
        level: r.level,
      };
    }
    return {
      subject: "person",
      id: r.user_id,
      name: names[r.user_id ?? ""] ?? "Сотрудник",
      level: r.level,
    };
  });
}
