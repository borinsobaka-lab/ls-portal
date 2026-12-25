import { z } from "zod/v4";

import type { CalendarFull } from "@/lib/calendar/types";

import {
  defineTool,
  PALETTE_HELP,
  ToolError,
  zId,
  zPaletteColor,
  type ToolContext,
  type ToolDef,
} from "../tool";
import {
  accessToRows,
  eventUrl,
  eventView,
  LEVEL_HELP,
  loadEvent,
  remindersView,
  repeatToRule,
  requireOccurrence,
  RESPONSE_TEXT,
  seriesChanges,
  seriesTimeChanged,
  timesPatch,
  zAccess,
  zEventId,
  zOccurrence,
  zReminders,
  zRepeat,
  zWhen,
} from "./calendar-common.server";

/** «Календарь» — действия: события, приглашения, общие календари. */

function validZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const TIME_HELP = `Время: событие со временем — start и end моментами ISO 8601 со смещением
  (2026-12-25T10:00:00+03:00); событие на весь день — датами ГГГГ-ММ-ДД (end — последний день включительно).`;

const zTimezone = z
  .string()
  .max(64)
  .refine(validZone, {
    message: "неизвестный часовой пояс — нужно название IANA, например Europe/Moscow",
  })
  .describe(
    "Часовой пояс события, IANA (Europe/Moscow): в нём считаются дни события на весь день и повторы. По умолчанию — пояс сотрудника",
  );
const zTitle = z.string().min(1).max(300);
const zDescription = z.string().max(20_000);
const zAttendees = z.array(zId("id человека из people_find")).max(200);
const zCallProvider = z
  .enum(["meet", "zoom", "telemost"])
  .optional()
  .describe(
    "Где звонок: meet — LadyFitPro, окно портала (по умолчанию); zoom — встреча в Zoom сотрудника, telemost — в его Яндекс Телемосте; Zoom и Телемост он должен заранее подключить в «Календарь» → «Интеграция». Задаёт и call: true. Ссылка Zoom или Телемоста появляется в течение минуты — в calendar_event_get",
  );
const COLOR_DESCRIBE = `Свой цвет события: ${PALETTE_HELP}`;

/** Напоминания по умолчанию, как в форме портала: за 15 минут; весь день — в его день в 9:00. */
const defaultReminders = (allDay: boolean) => (allDay ? [-540] : [15]);

// ================================================================ события

const eventCreate = defineTool({
  name: "calendar_event_create",
  section: "calendar",
  title: "Создать событие",
  description: `Создаёт событие или встречу от имени сотрудника — он организатор. Без calendar_id — в его личном
    календаре; в общем — нужен уровень edit или manage. ${TIME_HELP} Без end событие со временем длится час, на
    весь день — один день. Участникам (attendee_ids) приходит приглашение — уведомление «Приглашение: …» и личное
    сообщение от сотрудника с карточкой встречи; кого
    сотрудник может звать на встречи, показывает people_find (can). Описание — Markdown. Повтор — repeat. Файлы
    и картинки приложить нельзя. Возвращает карточку события с event_id и ссылкой.`,
  write: true,
  input: {
    title: zTitle.describe("Название"),
    start: zWhen(
      "Начало: момент ISO 8601 со смещением (событие со временем) или дата ГГГГ-ММ-ДД (событие на весь день)",
    ),
    end: zWhen(
      "Конец: момент со смещением или, у события на весь день, дата последнего дня включительно",
    ).optional(),
    calendar_id: zId(
      "Календарь из calendar_calendars_list; без него — личный календарь сотрудника",
    ).optional(),
    timezone: zTimezone.optional(),
    description: zDescription.optional().describe("Описание — Markdown"),
    attendee_ids: zAttendees.optional().describe("Кого пригласить"),
    reminders: zReminders
      .optional()
      .describe(
        `${zReminders.description}. По умолчанию — за 15 минут, у события на весь день — в его день в 9:00`,
      ),
    repeat: zRepeat.optional(),
    color: zPaletteColor.optional().describe(`${COLOR_DESCRIBE}. Без него — цвет календаря`),
    call: z
      .boolean()
      .optional()
      .describe(
        "Включить в событии звонок: у участников в портале появится «Подключиться» (сам звонок агент не ведёт)",
      ),
    call_provider: zCallProvider,
  },
  async run(a, ctx) {
    const tz = a.timezone ?? (await ctx.timeZone());
    const time = timesPatch(a, tz);
    const id = await ctx.rpc<string>("cal_event_save", {
      p_id: null,
      p: {
        calendar_id: a.calendar_id,
        title: a.title,
        tz,
        ...time.patch,
        description: a.description,
        attendees: a.attendee_ids,
        reminders: a.reminders ?? defaultReminders(time.allDay),
        rrule: a.repeat ? repeatToRule(a.repeat, time.startDay) : undefined,
        color: a.color,
        video: a.call ?? (a.call_provider ? true : undefined),
        call_provider: a.call_provider,
      },
    });
    return eventView(ctx, await loadEvent(ctx, id));
  },
});

/** Поля, общие для правки события и одного повторения. */
const editFields = {
  title: zTitle.optional().describe("Новое название"),
  start: zWhen(
    "Новое начало: момент со смещением или дата ГГГГ-ММ-ДД (событие на весь день). Без end длительность сохраняется",
  ).optional(),
  end: zWhen("Новый конец: момент со смещением или дата последнего дня включительно").optional(),
  description: zDescription
    .optional()
    .describe("Новое описание целиком — Markdown; пустая строка — убрать описание"),
  attendee_ids: zAttendees
    .optional()
    .describe(
      "Новый список участников целиком (организатор остаётся всегда): кого в нём нет — будет убран",
    ),
  add_attendee_ids: zAttendees.optional().describe("Пригласить ещё этих людей"),
  remove_attendee_ids: zAttendees.optional().describe("Убрать этих участников"),
  reminders: zReminders.optional(),
  color: zPaletteColor.nullable().optional().describe(`${COLOR_DESCRIBE}; null — цвет календаря`),
  call: z.boolean().optional().describe("Включить или выключить звонок в событии"),
  call_provider: zCallProvider,
};

type EditArgs = {
  title?: string;
  description?: string;
  attendee_ids?: string[];
  add_attendee_ids?: string[];
  remove_attendee_ids?: string[];
  reminders?: number[];
  color?: string | null;
  call?: boolean;
  call_provider?: "meet" | "zoom" | "telemost";
};

/** Поля правки, кроме времени, повтора и календаря, — для `cal_event_save`. */
function editPatch(a: EditArgs, current: { user_id: string }[]): Record<string, unknown> {
  const p: Record<string, unknown> = {};
  if (a.title !== undefined) p.title = a.title;
  if (a.description !== undefined) p.description = a.description;
  if (a.reminders !== undefined) p.reminders = a.reminders;
  if (a.color !== undefined) p.color = a.color;
  if (a.call !== undefined) p.video = a.call;
  if (a.call_provider !== undefined) {
    p.call_provider = a.call_provider;
    if (a.call === undefined) p.video = true;
  }
  if (a.attendee_ids || a.add_attendee_ids || a.remove_attendee_ids) {
    const drop = new Set(a.remove_attendee_ids ?? []);
    p.attendees = [
      ...new Set([
        ...(a.attendee_ids ?? current.map((x) => x.user_id)),
        ...(a.add_attendee_ids ?? []),
      ]),
    ].filter((id) => !drop.has(id));
  }
  return p;
}

const eventUpdate = defineTool({
  name: "calendar_event_update",
  section: "calendar",
  title: "Изменить событие",
  description: `Меняет событие; у повторяющегося — всю серию (одно повторение — calendar_occurrence_update).
    Передавайте только то, что меняется. ${TIME_HELP} Одно start без end переносит событие с той же
    длительностью. Если событие на весь день становится событием со временем (или наоборот), а reminders не
    переданы, напоминания ставятся по умолчанию. У серии start и end — время первого повторения (repeat.series_start из calendar_event_get):
    чтобы сдвинуть время всей серии, передайте дату первого повторения с новым временем. Смена времени, пояса
    или повтора серии безвозвратно сбрасывает её изменённые и отменённые отдельные повторения: если они есть,
    будет отказ, пока не передан reset_changed_occurrences: true (после подтверждения сотрудника); в ответе
    occurrences_reset — сколько сброшено. Участников меняют списком целиком
    (attendee_ids) или точечно (add_attendee_ids, remove_attendee_ids): новым приходит приглашение, остальным при
    переносе — «Встреча перенесена», убранным — «Вас убрали из встречи». Править может организатор и тот, у кого в
    календаре события уровень edit или manage. Возвращает обновлённую карточку.`,
  write: true,
  destructive: true,
  input: {
    event_id: zEventId,
    ...editFields,
    timezone: zTimezone.optional(),
    repeat: zRepeat
      .nullable()
      .optional()
      .describe("Новое правило повтора целиком; null — больше не повторять"),
    calendar_id: zId(
      "Перенести событие в другой календарь (нужен уровень edit или manage)",
    ).optional(),
    reset_changed_occurrences: z
      .boolean()
      .optional()
      .describe(
        "true — сменить время, пояс или повтор серии, сбросив её изменённые и отменённые повторения",
      ),
  },
  async run(a, ctx) {
    const e = await loadEvent(ctx, a.event_id);
    const tz = a.timezone ?? e.tz;
    const time = timesPatch(a, tz, e);
    const p = { ...editPatch(a, e.attendees), ...time.patch };
    if (time.allDay !== e.all_day && a.reminders === undefined)
      p.reminders = defaultReminders(time.allDay);
    if (a.timezone !== undefined) p.tz = a.timezone;
    if (a.calendar_id !== undefined) p.calendar_id = a.calendar_id;
    if (a.repeat !== undefined) {
      p.rrule = a.repeat ? repeatToRule(a.repeat, time.startDay) : null;
    }
    if (Object.keys(p).length === 0)
      throw new ToolError("Не передано ни одного поля для изменения");
    // Серия: смена времени удалит её отдельные повторения — только с явного согласия.
    let reset: { changed: number; cancelled: number } | undefined;
    if (seriesTimeChanged(e, p)) {
      const changes = await seriesChanges(ctx, e.id);
      if (changes.changed + changes.cancelled > 0) {
        if (!a.reset_changed_occurrences) {
          throw new ToolError(
            `У серии есть отдельные повторения: изменённых — ${changes.changed}, отменённых — ${changes.cancelled}. Смена времени, пояса или повтора серии их сбросит: изменённые вернутся к общему виду, отменённые появятся снова. Чтобы изменить одно повторение — calendar_occurrence_update; чтобы всё же изменить серию — уточните у сотрудника и повторите с reset_changed_occurrences: true. Ничего не сохранено`,
          );
        }
        reset = changes;
      }
    }
    await ctx.rpc("cal_event_save", { p_id: e.id, p });
    return { occurrences_reset: reset, ...(await eventView(ctx, await loadEvent(ctx, e.id))) };
  },
});

const occurrenceUpdate = defineTool({
  name: "calendar_occurrence_update",
  section: "calendar",
  title: "Изменить одно повторение",
  description: `Меняет одно повторение повторяющегося события — остальные повторения серии остаются как были.
    Повторение — event_id серии и occurrence (момент его начала из calendar_events). Изменённое повторение
    становится отдельным событием со своим event_id (в ответе) — дальше его правят calendar_event_update и
    удаляют calendar_event_delete по этому новому id. ${TIME_HELP} Одно start без end переносит повторение с той
    же длительностью. Участникам придёт «Встреча перенесена» / «Встреча изменена». Повтор и календарь у одного
    повторения не меняются.`,
  write: true,
  input: {
    event_id: zEventId,
    occurrence: zOccurrence("Какое повторение серии изменить"),
    ...editFields,
  },
  async run(a, ctx) {
    const e = await loadEvent(ctx, a.event_id, a.occurrence);
    requireOccurrence(e, a.occurrence);
    const time = timesPatch(a, e.tz, e);
    const p = { ...editPatch(a, e.attendees), ...time.patch };
    if (time.allDay !== e.all_day && a.reminders === undefined)
      p.reminders = defaultReminders(time.allDay);
    if (Object.keys(p).length === 0)
      throw new ToolError("Не передано ни одного поля для изменения");
    const id = await ctx.rpc<string>("cal_event_occurrence_save", {
      p_id: e.id,
      p_occ: a.occurrence,
      p,
    });
    return eventView(ctx, await loadEvent(ctx, id));
  },
});

const eventDelete = defineTool({
  name: "calendar_event_delete",
  section: "calendar",
  title: "Удалить событие или повторение",
  description: `Удаляет событие безвозвратно. У повторяющегося: с occurrence отменяется только это повторение
    (остальные остаются), с all_occurrences = true удаляется вся серия со всеми повторениями — одно из двух
    нужно указать. Участникам (кроме отказавшихся) приходит «Встреча отменена» / «Отменено: …». Удалить может
    только организатор (can_delete в calendar_event_get), даже если менять событие могут и другие; приглашённому, чтобы не идти, —
    calendar_event_respond с declined.`,
  write: true,
  destructive: true,
  input: {
    event_id: zEventId,
    occurrence: zOccurrence("Отменить только это повторение серии").optional(),
    all_occurrences: z
      .boolean()
      .default(false)
      .describe("Для повторяющегося события: удалить всю серию со всеми повторениями"),
  },
  async run(a, ctx) {
    const e = await loadEvent(ctx, a.event_id, a.occurrence);
    const series = !!e.rrule;
    if (series && a.occurrence && a.all_occurrences) {
      throw new ToolError(
        "Укажите что-то одно: occurrence — отменить одно повторение, all_occurrences — удалить всю серию",
      );
    }
    if (series && !a.occurrence && !a.all_occurrences) {
      throw new ToolError(
        "Это повторяющееся событие: передайте occurrence, чтобы отменить одно повторение, или all_occurrences = true, чтобы удалить всю серию",
      );
    }
    requireOccurrence(e, a.occurrence);
    await ctx.rpc("cal_event_delete", {
      p_id: e.id,
      p_occ: series && a.occurrence ? a.occurrence : null,
    });
    return {
      deleted:
        series && a.occurrence ? "одно повторение" : series ? "вся серия повторений" : "событие",
      title: e.title,
      event_id: e.id,
    };
  },
});

// ================================================================ приглашения

const eventRespond = defineTool({
  name: "calendar_event_respond",
  section: "calendar",
  title: "Ответить на приглашение",
  description: `Ответ сотрудника на приглашение во встречу: accepted — придёт, declined — не придёт, maybe —
    возможно. Ответ можно менять. У повторяющейся встречи ответ один на всю серию. Организатору приходит
    уведомление («… придёт» / «не придёт»). После declined встреча из чужого календаря в событиях сотрудника
    (calendar_events) больше не показывается. Отвечать может только участник. Приглашения без ответа — calendar_invites.`,
  write: true,
  idempotent: true,
  input: {
    event_id: zEventId,
    response: z.enum(["accepted", "declined", "maybe"]).describe("Ответ"),
  },
  async run(a, ctx) {
    await ctx.rpc("cal_event_respond", { p_id: a.event_id, p_response: a.response });
    const e = await loadEvent(ctx, a.event_id);
    return {
      event_id: e.id,
      title: e.title,
      my_response: RESPONSE_TEXT[e.my_response ?? "pending"],
      url: eventUrl(ctx, e.id),
    };
  },
});

const eventSetReminders = defineTool({
  name: "calendar_event_set_reminders",
  section: "calendar",
  title: "Свои напоминания о событии",
  description: `Когда напомнить о событии самому сотруднику (его личные напоминания; у других участников — свои).
    Только участнику события. null — вернуть напоминания, заданные в событии; [] — не напоминать. Напоминания
    события для всех участников меняет calendar_event_update (reminders).`,
  write: true,
  idempotent: true,
  input: {
    event_id: zEventId,
    minutes: zReminders
      .nullable()
      .describe(`${zReminders.description}. null — как в событии, [] — не напоминать`),
  },
  async run(a, ctx) {
    await ctx.rpc("cal_event_my_reminders", { p_id: a.event_id, p_minutes: a.minutes });
    const e = await loadEvent(ctx, a.event_id);
    return {
      event_id: e.id,
      title: e.title,
      my_reminders: remindersView(e.my_reminders, e.all_day),
      no_reminders: e.my_reminders?.length === 0 ? true : undefined,
    };
  },
});

// ================================================================ общие календари

const zCalColor = zPaletteColor.describe(`Цвет календаря: ${PALETTE_HELP}`);
const ACCESS_HELP = `access — кому открыт: вся компания (нужно право «Календари компании»), подразделение (своё или
  ниже — руководителю и заместителю), участники проекта (сотрудник — участник проекта), отдельный сотрудник
  (кого можно звать на встречи); что доступно сотруднику — calendar_access_options. ${LEVEL_HELP}`;

async function calendarResult(ctx: ToolContext, id: string) {
  const c = await ctx.rpc<CalendarFull>("cal_calendar_get", { p_id: id });
  return {
    id: c.id,
    name: c.name,
    kind: c.kind,
    color: c.color,
    description: c.description,
    my_level: c.level,
    opened_to: c.access ? c.access.length : undefined,
    url: ctx.link(`/calendar?settings=${c.id}`),
  };
}

const calendarCreate = defineTool({
  name: "calendar_calendar_create",
  section: "calendar",
  title: "Создать общий календарь",
  description: `Создаёт общий календарь — сотрудник его владелец (уровень manage). Без access календарь видит
    только он. ${ACCESS_HELP} Личный календарь у сотрудника уже есть — его не создают. Возвращает id календаря
    — его передают в calendar_event_create.`,
  write: true,
  input: {
    name: z.string().min(1).max(200).describe("Название календаря"),
    color: zCalColor.default("blue"),
    description: z.string().max(2000).optional().describe("Описание — обычный текст"),
    access: zAccess.optional().describe("Кому открыт календарь"),
  },
  async run(a, ctx) {
    const id = await ctx.rpc<string>("cal_calendar_save", {
      p_id: null,
      p: {
        name: a.name,
        color: a.color,
        description: a.description,
        access: a.access ? accessToRows(a.access) : undefined,
      },
    });
    return calendarResult(ctx, id);
  },
});

const calendarUpdate = defineTool({
  name: "calendar_calendar_update",
  section: "calendar",
  title: "Изменить календарь",
  description: `Меняет название, цвет, описание календаря и — у общего — кому он открыт. Передавайте только то, что
    меняется. access заменяет список целиком: возьмите текущий из calendar_calendar_get, поправьте и верните
    весь; [] — календарь остаётся только владельцу. ${ACCESS_HELP} Менять может тот, кто управляет календарём
    (manage); у личного календаря меняются название, цвет и описание.`,
  write: true,
  input: {
    calendar_id: zId("id календаря из calendar_calendars_list"),
    name: z.string().min(1).max(200).optional().describe("Новое название"),
    color: zCalColor.optional(),
    description: z.string().max(2000).optional().describe("Новое описание; пустая строка — убрать"),
    access: zAccess.optional().describe("Новый список «кому открыт» целиком"),
  },
  async run(a, ctx) {
    if (
      a.name === undefined &&
      a.color === undefined &&
      a.description === undefined &&
      a.access === undefined
    ) {
      throw new ToolError("Не передано ни одного поля для изменения");
    }
    // База при сохранении заменяет название, цвет и описание — берём прежние.
    const c = await ctx.rpc<CalendarFull>("cal_calendar_get", { p_id: a.calendar_id });
    await ctx.rpc("cal_calendar_save", {
      p_id: c.id,
      p: {
        name: a.name ?? c.name,
        color: a.color ?? c.color,
        description: a.description ?? c.description ?? "",
        access: a.access ? accessToRows(a.access) : undefined,
      },
    });
    return calendarResult(ctx, c.id);
  },
});

const calendarDelete = defineTool({
  name: "calendar_calendar_delete",
  section: "calendar",
  title: "Удалить общий календарь",
  description: `Удаляет общий календарь безвозвратно вместе со всеми его событиями — у всех, кому он был открыт.
    Только тот, кто управляет календарём (manage). Личный календарь не удаляется.`,
  write: true,
  destructive: true,
  input: { calendar_id: zId("id общего календаря из calendar_calendars_list") },
  async run(a, ctx) {
    const c = await ctx.rpc<CalendarFull>("cal_calendar_get", { p_id: a.calendar_id });
    await ctx.rpc("cal_calendar_delete", { p_id: c.id });
    return { deleted: true, id: c.id, name: c.name };
  },
});

export const CALENDAR_WRITE_TOOLS: ToolDef[] = [
  eventCreate,
  eventUpdate,
  occurrenceUpdate,
  eventDelete,
  eventRespond,
  eventSetReminders,
  calendarCreate,
  calendarUpdate,
  calendarDelete,
];
