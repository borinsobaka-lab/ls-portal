import { z } from "zod/v4";

import { rruleText } from "@/lib/calendar/logic";
import type { GoogleAccount, GoogleOccurrence } from "@/lib/calendar/google";
import type {
  CalEvent,
  CalInvite,
  CalOccurrence,
  CalOverlays,
  CalSourceOptions,
  Calendar,
  CalendarFull,
} from "@/lib/calendar/types";
import { ABSENCE_KIND_LABEL, type AbsenceKind } from "@/lib/people-calendar";
import { localDay } from "@/lib/tasks/logic";

import { zonedIso } from "../time";
import { defineTool, zId, zLimit, type ToolContext, type ToolDef } from "../tool";
import {
  accessView,
  clipText,
  eventUrl,
  eventView,
  LEVEL_HELP,
  loadEvent,
  loadUnits,
  PERIODS,
  person,
  resolveRange,
  RESPONSE_TEXT,
  whenView,
  zEventId,
  zOccurrence,
  zWhen,
} from "./calendar-common.server";
import { CALENDAR_WRITE_TOOLS } from "./calendar-write.server";

/**
 * «Календарь»: те же RPC, что у кнопок портала (`cal_*`). Чтение — здесь,
 * действия — `calendar-write.server.ts`, общее — `calendar-common.server.ts`.
 * Событие называют его id; повторение серии — id серии + момент начала
 * повторения (`occurrence`).
 */

/** Календари сотрудника; личный заводится при первом обращении (как при открытии раздела). */
const loadCalendars = async (ctx: ToolContext) =>
  (await ctx.rpc<Calendar[] | null>("cal_calendars_list")) ?? [];

function calendarBrief(c: Calendar, names: Record<string, string>, ctx: ToolContext) {
  return {
    id: c.id,
    name: c.name,
    kind: c.kind,
    color: c.color,
    description: c.description,
    owner: c.kind === "shared" ? person(c.owner_id, names) : undefined,
    my_level: c.level,
    url: c.kind === "shared" ? ctx.link(`/calendar?settings=${c.id}`) : undefined,
  };
}

// ================================================================ календари

const calendarsList = defineTool({
  name: "calendar_calendars_list",
  section: "calendar",
  title: "Мои календари",
  description: `Календари, которые видит сотрудник: его личный (kind = personal, один, события по умолчанию
    создаются в нём) и общие (kind = shared), открытые ему. У каждого — id, название, цвет, владелец и my_level —
    что сотруднику можно в календаре. ${LEVEL_HELP} Кому открыт общий календарь — calendar_calendar_get.`,
  input: {},
  async run(_a, ctx) {
    const cals = await loadCalendars(ctx);
    const names = await ctx.people(cals.map((c) => c.owner_id));
    return { calendars: cals.map((c) => calendarBrief(c, names, ctx)) };
  },
});

const calendarGet = defineTool({
  name: "calendar_calendar_get",
  section: "calendar",
  title: "Календарь: настройки и кому открыт",
  description: `Карточка календаря: название, цвет, описание, владелец, уровень сотрудника. Тому, кто управляет
    календарём (my_level = manage), — ещё и access: кому он открыт (вся компания, подразделения, участники
    проектов, сотрудники) и с каким уровнем — в том же виде, в каком список принимает calendar_calendar_update.
    ${LEVEL_HELP}`,
  input: { calendar_id: zId("id календаря из calendar_calendars_list") },
  async run(a, ctx) {
    const c = await ctx.rpc<CalendarFull>("cal_calendar_get", { p_id: a.calendar_id });
    const names = await ctx.people([c.owner_id]);
    return {
      ...calendarBrief(c, names, ctx),
      access: c.access ? await accessView(ctx, c.access) : undefined,
    };
  },
});

const accessOptions = defineTool({
  name: "calendar_access_options",
  section: "calendar",
  title: "Кому можно открыть общий календарь",
  description: `Кому сотрудник вправе открыть общий календарь (для access в calendar_calendar_create и
    calendar_calendar_update): можно ли всей компании (нужно право «Календари компании»), какие подразделения
    (свои, где он руководитель или заместитель, и ниже; с правом — все) и проекты (где он участник) — с id.
    Отдельного сотрудника можно добавить любого, кого сотруднику можно звать на встречи (people_find).`,
  input: {},
  async run(_a, ctx) {
    const [options, units] = await Promise.all([
      ctx.rpc<CalSourceOptions>("cal_source_options"),
      loadUnits(ctx),
    ]);
    return {
      company: options.company,
      units: (options.units ?? []).map((id) => {
        const u = units.get(id);
        return { id, name: u?.name, parent: units.get(u?.parent_id ?? "")?.name };
      }),
      projects: (options.projects ?? []).map((p) => ({ id: p.id, name: p.title })),
    };
  },
});

// ================================================================ события

const DETAILS_MAX = 60;

/** Карточки событий пачками: участники с ответами и описание. */
async function loadDetails(ctx: ToolContext, ids: string[]): Promise<Map<string, CalEvent>> {
  const out = new Map<string, CalEvent>();
  for (let i = 0; i < ids.length; i += 10) {
    const part = await Promise.all(
      ids.slice(i, i + 10).map((id) => loadEvent(ctx, id).catch(() => null)),
    );
    for (const e of part) if (e) out.set(e.id, e);
  }
  return out;
}

const LAYERS = ["tasks", "birthdays", "absences"] as const;

const events = defineTool({
  name: "calendar_events",
  section: "calendar",
  title: "События за период",
  description: `Что у сотрудника в календаре за период — одним вызовом: события всех его календарей (и встречи,
    куда его пригласили) по времени начала, повторяющиеся — развёрнуты по повторениям. Период — period (today
    по умолчанию, tomorrow, week — текущая неделя с понедельника, next_week, month — текущий месяц, next_7_days,
    next_30_days) либо from / to: даты ГГГГ-ММ-ДД в поясе сотрудника (to включительно) или моменты со смещением.
    У события: event_id, название, время в поясе сотрудника (start / end; у события на весь день — all_day, date
    и date_to), календарь, организатор, участники с ответами (придёт / не придёт / возможно / не ответил(а)),
    my_response, начало описания, ссылка. У повторяющегося — recurring и occurrence: момент этого повторения, его
    передают в calendar_event_get, calendar_occurrence_update и calendar_event_delete. Вместе с событиями — слои,
    как на сетке портала: task_deadlines (сроки открытых задач, где сотрудник исполнитель или соисполнитель),
    birthdays и absences (дни рождения и отсутствия коллег по подразделениям и подчинённых), а при подключённом
    Google Календаре — google_events (только чтение). has_more — событий больше limit: следующая страница — from =
    next_from.`,
  input: {
    period: z
      .enum(PERIODS)
      .optional()
      .describe("Готовый период в поясе сотрудника; не нужен, если заданы from / to"),
    from: zWhen(
      "Начало периода: дата ГГГГ-ММ-ДД (с полуночи в поясе сотрудника) или момент ISO 8601 со смещением",
    ).optional(),
    to: zWhen(
      "Конец периода: дата ГГГГ-ММ-ДД (включительно) или момент со смещением; без него — сутки от from. Период — до 400 дней",
    ).optional(),
    calendar_ids: z
      .array(zId("id календаря из calendar_calendars_list"))
      .max(100)
      .optional()
      .describe("Только эти календари; без параметра — все календари сотрудника"),
    query: z.string().max(200).optional().describe("Только события с этим текстом в названии"),
    layers: z
      .array(z.enum(LAYERS))
      .default([...LAYERS])
      .describe(
        "Слои: tasks — сроки задач, birthdays — дни рождения, absences — отсутствия; [] — только события",
      ),
    include_google: z
      .boolean()
      .default(true)
      .describe("События из подключённого Google Календаря сотрудника"),
    details: z
      .boolean()
      .default(true)
      .describe(
        "Участники с ответами и начало описания (первые 60 разных событий); false — короче и быстрее для длинного периода",
      ),
    limit: zLimit(300, 100),
  },
  async run(a, ctx) {
    const [cals, tz] = await Promise.all([loadCalendars(ctx), ctx.timeZone()]);
    const range = resolveRange(a, tz);
    const calName = new Map(cals.map((c) => [c.id, c.name]));
    const [found, overlays, google] = await Promise.all([
      ctx.rpc<CalOccurrence[] | null>("cal_events_range", {
        p_from: range.from,
        p_to: range.to,
        p_calendars: a.calendar_ids ?? cals.map((c) => c.id),
      }),
      a.layers.length > 0
        ? ctx.rpc<CalOverlays>("cal_overlays", { p_from: range.from, p_to: range.to })
        : null,
      a.include_google
        ? ctx.rpc<GoogleOccurrence[] | null>("cal_google_range", {
            p_from: range.from,
            p_to: range.to,
          })
        : null,
    ]);

    const q = a.query?.trim().toLowerCase();
    const all = (found ?? []).filter((o) => !q || o.title.toLowerCase().includes(q));
    const page = all.slice(0, a.limit);
    const details = a.details
      ? await loadDetails(ctx, [...new Set(page.map((o) => o.id))].slice(0, DETAILS_MAX))
      : new Map<string, CalEvent>();

    const personIds = new Set<string | null>();
    for (const o of page) personIds.add(o.organizer_id);
    for (const e of details.values()) for (const p of e.attendees) personIds.add(p.user_id);
    for (const b of overlays?.birthdays ?? []) personIds.add(b.user_id);
    for (const x of overlays?.absences ?? []) personIds.add(x.user_id);
    const names = await ctx.people(personIds);

    const googleCals =
      google && google.length > 0
        ? new Map(
            ((await ctx.rpc<GoogleAccount | null>("cal_google_get"))?.google_calendars ?? []).map(
              (c) => [c.id, c.name],
            ),
          )
        : new Map<string, string>();

    return {
      period: { from: zonedIso(range.from, tz), to: zonedIso(range.to, tz), timezone: tz },
      events: page.map((o) => {
        const d = details.get(o.id);
        return {
          event_id: o.id,
          title: o.title,
          ...whenView(o, tz),
          recurring: o.recurring || undefined,
          occurrence: o.recurring ? zonedIso(o.occ, tz) : undefined,
          calendar: calName.get(o.calendar_id) ?? "календарь организатора (приглашение)",
          organizer: o.organizer_id ? (names[o.organizer_id] ?? "Сотрудник") : undefined,
          my_response: o.my_response ? RESPONSE_TEXT[o.my_response] : undefined,
          attendees:
            d && d.attendees.length > 1
              ? d.attendees.map((p) => ({
                  name: names[p.user_id] ?? "Сотрудник",
                  response: RESPONSE_TEXT[p.response] ?? p.response,
                }))
              : undefined,
          attendees_count: !d && o.attendees > 1 ? o.attendees : undefined,
          description: clipText(d?.description, 300),
          location: o.location,
          call: o.video || undefined,
          can_edit: o.can_edit,
          url: eventUrl(ctx, o.id, o.recurring ? o.occ : null),
        };
      }),
      has_more: all.length > page.length || undefined,
      next_from: all.length > page.length ? zonedIso(all[page.length].start, tz) : undefined,
      task_deadlines: a.layers.includes("tasks")
        ? (overlays?.tasks ?? []).map((t) => ({
            number: t.number,
            title: t.title,
            deadline: zonedIso(t.deadline, tz),
            status: t.status,
            urgent: t.urgent || undefined,
            url: ctx.link(`/tasks/${t.number}`),
          }))
        : undefined,
      birthdays: a.layers.includes("birthdays")
        ? (overlays?.birthdays ?? []).map((b) => ({
            person: person(b.user_id, names),
            date: b.day,
          }))
        : undefined,
      absences: a.layers.includes("absences")
        ? (overlays?.absences ?? []).map((x) => ({
            person: person(x.user_id, names),
            kind: ABSENCE_KIND_LABEL[x.kind as AbsenceKind] ?? x.kind,
            from: x.starts_on,
            to: x.ends_on,
          }))
        : undefined,
      google_events: (google ?? []).map((g) => ({
        title: g.title,
        ...whenView(
          {
            all_day: g.all_day,
            start: g.start,
            end: g.end,
            day_from: g.day_from ?? g.start.slice(0, 10),
            day_to: g.day_to ?? g.day_from ?? g.start.slice(0, 10),
          },
          tz,
        ),
        google_calendar: googleCals.get(g.gcal_id),
        description: clipText(g.description, 300),
        location: g.location,
        google_url: g.html_link,
        meet_url: g.meet_link,
      })),
    };
  },
});

const eventGet = defineTool({
  name: "calendar_event_get",
  section: "calendar",
  title: "Событие целиком",
  description: `Карточка события: название, время в поясе сотрудника (у события на весь день — date и date_to),
    календарь, описание (Markdown), организатор и участники с id и ответами, мой ответ, напоминания события
    (reminders) и свои (my_reminders, если отличаются), повтор (repeat: правило, текст и series_start — начало
    первого повторения), ссылка. Для повторяющегося передайте occurrence — карточка покажет время этого
    повторения; без него — первое. changed_occurrence_of — это изменённое повторение серии (отдельное событие).
    Видят событие те, кому открыт его календарь, и участники.`,
  input: {
    event_id: zEventId,
    occurrence: zOccurrence("Повторение серии").optional(),
  },
  async run(a, ctx) {
    return eventView(ctx, await loadEvent(ctx, a.event_id, a.occurrence));
  },
});

// ================================================================ приглашения

const invites = defineTool({
  name: "calendar_invites",
  section: "calendar",
  title: "Приглашения, ждущие ответа",
  description: `Встречи, куда сотрудника пригласили, а он ещё не ответил (не прошедшие, до 50, по времени начала):
    event_id, название, время, повтор, организатор, ссылка; count — сколько всего ждут ответа (счётчик раздела
    «Календарь»). Ответить — calendar_event_respond.`,
  input: {},
  async run(_a, ctx) {
    const [rows, counters, tz] = await Promise.all([
      ctx.rpc<CalInvite[] | null>("cal_invites"),
      ctx.rpc<{ invites: number }>("cal_counters"),
      ctx.timeZone(),
    ]);
    const list = rows ?? [];
    const names = await ctx.people(list.map((i) => i.organizer_id));
    return {
      count: counters?.invites ?? list.length,
      invites: list.map((i) => {
        const dayFrom = localDay(new Date(i.starts_at), i.tz);
        return {
          event_id: i.id,
          title: i.title,
          ...whenView(
            {
              all_day: i.all_day,
              start: i.starts_at,
              end: i.ends_at,
              day_from: dayFrom,
              day_to: localDay(new Date(Date.parse(i.ends_at) - 60_000), i.tz),
            },
            tz,
          ),
          repeat: i.rrule ? rruleText(i.rrule, dayFrom) : undefined,
          organizer: person(i.organizer_id, names),
          url: eventUrl(ctx, i.id),
        };
      }),
    };
  },
});

// ================================================================ Google

const GOOGLE_STATUS: Record<string, string> = {
  ok: "работает",
  error: "ошибка синхронизации",
  revoked: "доступ отозван в Google — нужно подключить заново",
};

const googleStatus = defineTool({
  name: "calendar_google_status",
  section: "calendar",
  title: "Подключение Google Календаря",
  description: `Подключён ли у сотрудника Google Календарь и как настроен: почта Google, что загружается в портал
    (import) и что выгружается в Google (export), когда синхронизировалось, ошибка. Только чтение: подключить,
    отключить и настроить можно в портале — «Календарь» → «Интеграция». Сами события Google за период отдаёт
    calendar_events (google_events).`,
  input: {},
  async run(_a, ctx) {
    const [g, tz] = await Promise.all([
      ctx.rpc<GoogleAccount | null>("cal_google_get"),
      ctx.timeZone(),
    ]);
    const settings = ctx.link("/calendar/integration");
    if (!g) return { connected: false, settings_url: settings };
    const gcalName = new Map((g.google_calendars ?? []).map((c) => [c.id, c.name]));
    const shared = g.export_shared?.length
      ? new Map((await loadCalendars(ctx)).map((c) => [c.id, c.name]))
      : new Map<string, string>();
    return {
      connected: true,
      google_email: g.google_email,
      status: GOOGLE_STATUS[g.status] ?? g.status,
      last_error: g.last_error,
      syncing: g.syncing || undefined,
      import: g.import_enabled
        ? {
            google_calendars: (g.import_calendar_ids ?? []).map((id) => gcalName.get(id) ?? id),
            events_loaded: g.imported_count,
            last_at: zonedIso(g.last_import_at, tz),
          }
        : "выключена",
      export: g.export_enabled
        ? {
            to:
              g.export_target === "own"
                ? "календарь «LadyFitPro» в Google"
                : "основной календарь Google",
            personal_calendar: g.export_personal,
            invites: g.export_invites,
            shared_calendars: (g.export_shared ?? []).map((id) => shared.get(id) ?? id),
            events_exported: g.exported_count,
            last_at: zonedIso(g.last_export_at, tz),
          }
        : "выключена",
      connected_at: zonedIso(g.connected_at, tz),
      settings_url: settings,
    };
  },
});

export const CALENDAR_TOOLS: ToolDef[] = [
  calendarsList,
  calendarGet,
  accessOptions,
  events,
  eventGet,
  invites,
  googleStatus,
  ...CALENDAR_WRITE_TOOLS,
];
