import { z } from "zod/v4";

import { taskErrorText } from "@/lib/tasks/errors";
import {
  addDays,
  hhmm,
  localDay,
  nextWorkingDay,
  plural,
  recurrenceText,
  zoned,
} from "@/lib/tasks/logic";
import type {
  Recurrence,
  RecurrenceRule,
  RecurrenceTask,
  TaskTemplate,
  TemplateField,
} from "@/lib/tasks/types";
import type { DayKind } from "@/lib/tasks/work-calendar";

import { blocksToMarkdown, markdownToBlocks } from "../markdown";
import { zonedIso } from "../time";
import {
  collectIds,
  defineTool,
  ToolError,
  zDate,
  zId,
  type ToolContext,
  type ToolDef,
} from "../tool";
import { loadTask, MY_ROLE, person, zNumber } from "./tasks-shared.server";

/**
 * «Задачи» — регулярные задачи и шаблоны (общая «заготовка задачи» без дат),
 * руководителю — подчинённые, отчёт по команде, массовые действия, передача
 * задач сотрудника. Те же RPC, что у страниц «Регулярные», «Шаблоны»,
 * «Подчинённые» (`components/tasks/recurring-page.tsx`, `templates-page.tsx`,
 * `team-page.tsx`, `task-bulk.tsx`, `transfer-dialog.tsx`).
 */

// ================================================================ заготовка задачи

const zTime = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "нужно время ЧЧ:ММ")
  .describe("Время ЧЧ:ММ в поясе сотрудника");

const zDraft = z.object({
  title: z.string().min(1).max(300).optional().describe("Название задачи"),
  description: z
    .string()
    .max(50_000)
    .nullable()
    .optional()
    .describe("Описание задачи — Markdown; null — убрать"),
  project_id: zId("id проекта из tasks_projects")
    .nullable()
    .optional()
    .describe("Проект задачи (id из tasks_projects); null — без проекта"),
  assignee_ids: z
    .array(zId("id человека из people_find"))
    .max(50)
    .optional()
    .describe("Исполнители; пусто — задача ставится самому постановщику"),
  mode: z
    .enum(["shared", "separate"])
    .optional()
    .describe(
      "Нескольким исполнителям: shared — одна общая задача (первый — исполнитель, остальные — соисполнители), separate — отдельная задача каждому",
    ),
  head_id: zId("id человека из people_find")
    .nullable()
    .optional()
    .describe("Руководитель задачи; null — убрать"),
  coassignee_ids: z.array(zId("id человека")).max(50).optional().describe("Соисполнители"),
  watcher_ids: z.array(zId("id человека")).max(50).optional().describe("Наблюдатели"),
  checklists: z
    .array(
      z.object({
        title: z.string().min(1).max(200).describe("Название чек-листа"),
        items: z
          .array(
            z.object({
              text: z.string().min(1).max(500).describe("Текст пункта"),
              assignee_id: zId("Исполнитель пункта").optional(),
            }),
          )
          .min(1)
          .max(100),
      }),
    )
    .max(10)
    .optional()
    .describe("Чек-листы (заменяются целиком)"),
  urgent: z.boolean().optional().describe("Срочная"),
  requires_review: z.boolean().optional().describe("Требует проверки постановщиком"),
  result_required: z.boolean().optional().describe("Нужен результат — без него не завершить"),
  tag_ids: z.array(zId("id тега из tasks_tags")).max(10).optional().describe("Теги"),
  deadline_days: z
    .number()
    .int()
    .min(0)
    .max(365)
    .nullable()
    .optional()
    .describe(
      "Срок — через столько рабочих дней после постановки (0 — в день постановки); null — без срока",
    ),
  deadline_time: zTime
    .nullable()
    .optional()
    .describe(
      "К какому времени срок (ЧЧ:ММ); null — к концу рабочего дня постановщика. Только вместе с deadline_days",
    ),
  remind_before_minutes: z
    .number()
    .int()
    .min(0)
    .max(10_080)
    .nullable()
    .optional()
    .describe(
      "Напоминание постановщику за столько минут до срока (0 — в момент срока); null — не напоминать. Только при сроке",
    ),
});
type DraftArgs = z.infer<typeof zDraft>;

const DRAFT_HELP = `Поля задачи (task): название, описание (Markdown), проект, исполнители и режим для нескольких,
  руководитель задачи, соисполнители, наблюдатели, чек-листы, срочность, «Требует проверки», «Нужен результат»,
  теги, срок «через N рабочих дней» (deadline_days, deadline_time) и напоминание постановщику. Дат в заготовке
  нет — срок считается от дня постановки по производственному календарю.`;

/** Аргументы инструмента → поля задачи базы; `previous` — что было (правка: меняется только переданное). */
function draftToDb(a: DraftArgs, previous?: RecurrenceTask | null): RecurrenceTask {
  const t: RecurrenceTask = { ...(previous ?? { title: "" }) };
  if (a.title !== undefined) t.title = a.title;
  if (a.description !== undefined) {
    t.description = a.description
      ? (markdownToBlocks(a.description, previous?.description) as unknown[])
      : null;
  }
  if (a.project_id !== undefined) t.project_id = a.project_id;
  if (a.assignee_ids !== undefined) t.assignees = a.assignee_ids;
  if (a.mode !== undefined) t.mode = a.mode;
  if (a.head_id !== undefined) t.head = a.head_id;
  if (a.coassignee_ids !== undefined) t.coassignees = a.coassignee_ids;
  if (a.watcher_ids !== undefined) t.watchers = a.watcher_ids;
  if (a.checklists !== undefined) t.checklists = a.checklists;
  if (a.urgent !== undefined) t.urgent = a.urgent;
  if (a.requires_review !== undefined) t.requires_review = a.requires_review;
  if (a.result_required !== undefined) t.result_required = a.result_required;
  if (a.tag_ids !== undefined) t.tags = a.tag_ids;
  if (a.deadline_days !== undefined) t.deadline_days = a.deadline_days;
  if (a.deadline_time !== undefined) t.deadline_time = a.deadline_time;
  if (a.remind_before_minutes !== undefined) {
    t.reminder =
      a.remind_before_minutes === null ? null : { before_minutes: a.remind_before_minutes };
  }
  if (t.deadline_days === null || t.deadline_days === undefined) {
    t.deadline_days = null;
    t.deadline_time = null;
    t.reminder = null;
  }
  return t;
}

const draftPeople = (t: RecurrenceTask) =>
  collectIds(t, /^(assignees|coassignees|watchers|head|assignee_id)$/);

const offsetText = (days: number) =>
  days === 0
    ? "в день постановки"
    : `через ${days} ${plural(days, "рабочий день", "рабочих дня", "рабочих дней")}`;

function deadlineText(t: RecurrenceTask) {
  if (t.deadline_days === null || t.deadline_days === undefined) return "без срока";
  return `${offsetText(t.deadline_days)}, ${
    t.deadline_time ? `к ${hhmm(t.deadline_time)}` : "к концу рабочего дня постановщика"
  }`;
}

/** Кому и к какому сроку — одной строкой для списков. */
function whoBrief(t: RecurrenceTask, names: Record<string, string>) {
  const list = (ids?: string[]) => (ids ?? []).map((id) => names[id] ?? "Сотрудник");
  const assignees = list(t.assignees);
  return {
    assignees: assignees.length ? assignees : ["постановщик (сам)"],
    mode:
      assignees.length > 1
        ? t.mode === "separate"
          ? "отдельная задача каждому"
          : "одна общая задача"
        : undefined,
    deadline: deadlineText(t),
  };
}

type TagRow = { id: string; name: string };

/** Заготовка целиком — для модели: Markdown, имена, подписи. */
function draftView(t: RecurrenceTask, names: Record<string, string>, tags: TagRow[]) {
  const people = (ids?: string[]) => (ids ?? []).map((id) => person(id, names));
  return {
    title: t.title,
    description: blocksToMarkdown(t.description),
    project_id: t.project_id,
    assignees: people(t.assignees),
    mode:
      (t.assignees ?? []).length > 1
        ? t.mode === "separate"
          ? "separate — отдельная задача каждому"
          : "shared — одна общая задача"
        : undefined,
    head: person(t.head, names),
    coassignees: people(t.coassignees),
    watchers: people(t.watchers),
    checklists: (t.checklists ?? []).map((c) => ({
      title: c.title,
      items: c.items.map((i) => ({ text: i.text, assignee: person(i.assignee_id, names) })),
    })),
    urgent: t.urgent || undefined,
    requires_review: t.requires_review || undefined,
    result_required: t.result_required || undefined,
    tags: (t.tags ?? []).map((id) => ({
      id,
      name: tags.find((g) => g.id === id)?.name ?? "(тег удалён)",
    })),
    deadline: deadlineText(t),
    deadline_days: t.deadline_days,
    deadline_time: t.deadline_time ? hhmm(t.deadline_time) : undefined,
    remind_before_minutes: t.reminder?.before_minutes,
    files: (t.files ?? []).map((f) => f.name),
  };
}

const loadTags = async (ctx: ToolContext, t: RecurrenceTask) =>
  t.tags?.length ? ((await ctx.rpc<TagRow[] | null>("task_tags_list")) ?? []) : [];

/**
 * Срок «через N рабочих дней» от сегодня — как считает база для регулярных
 * (`work_add_days`): выходной сегодня — от ближайшего рабочего дня.
 */
async function offsetDeadline(ctx: ToolContext, days: number, time?: string | null) {
  const [tz, settings] = await Promise.all([
    ctx.timeZone(),
    ctx.rpc<{ workday_end?: string } | null>("portal_settings_get"),
  ]);
  const today = localDay(new Date(), tz);
  const rows =
    (await ctx.rpc<{ day: string; kind: DayKind }[] | null>("work_calendar_range", {
      p_from: today,
      p_to: addDays(today, Math.min(days * 2 + 60, 790)),
    })) ?? [];
  const cal = new Map(rows.map((d) => [d.day, d.kind]));
  let day = nextWorkingDay(today, cal);
  for (let i = 0; i < days; i++) day = nextWorkingDay(addDays(day, 1), cal);
  return zoned(day, hhmm(time || settings?.workday_end), tz).toISOString();
}

// ================================================================ регулярные задачи

const zRule = z
  .object({
    freq: z
      .enum(["daily", "workdays", "weekly", "monthly", "after_close"])
      .describe(
        "daily — каждый день; workdays — по рабочим дням (производственный календарь); weekly — по дням недели (weekdays); monthly — по числам месяца (monthdays); after_close — через after_days дней после того, как выполнена прошлая",
      ),
    weekdays: z
      .array(z.number().int().min(1).max(7))
      .min(1)
      .max(7)
      .optional()
      .describe("Дни недели для weekly: 1 — понедельник … 7 — воскресенье"),
    monthdays: z
      .array(z.number().int().min(1).max(31))
      .min(1)
      .max(31)
      .optional()
      .describe("Числа месяца для monthly (числа нет в месяце — последний день)"),
    after_days: z
      .number()
      .int()
      .min(0)
      .max(365)
      .optional()
      .describe("Для after_close: через сколько дней после выполнения прошлой (0 — в тот же день)"),
  })
  .describe("Расписание");

function ruleToDb(r: z.infer<typeof zRule>): RecurrenceRule {
  switch (r.freq) {
    case "weekly":
      if (!r.weekdays?.length) throw new ToolError("Для weekly укажите дни недели (weekdays)");
      return { freq: "weekly", weekdays: [...new Set(r.weekdays)].sort((x, y) => x - y) };
    case "monthly":
      if (!r.monthdays?.length) throw new ToolError("Для monthly укажите числа месяца (monthdays)");
      return { freq: "monthly", monthdays: [...new Set(r.monthdays)].sort((x, y) => x - y) };
    case "after_close":
      return { freq: "after_close", after_days: r.after_days ?? 0 };
    default:
      return { freq: r.freq };
  }
}

const MODE_LABEL: Record<string, string> = {
  wait: "wait — новая не ставится, пока прошлая не выполнена",
  skip: "skip — невыполненная прошлая отменяется («Пропущена»), ставится новая",
};

const loadRecurrences = async (ctx: ToolContext) =>
  (await ctx.rpc<Recurrence[] | null>("task_recurrences_list")) ?? [];

function recurrenceBrief(
  r: Recurrence,
  names: Record<string, string>,
  tz: string,
  ctx: ToolContext,
) {
  return {
    id: r.id,
    title: r.title,
    schedule: recurrenceText(r.rule, r.at_time),
    active: r.active,
    mine: r.mine,
    creator: r.mine ? undefined : names[r.owner_id],
    my_role: r.my_role ? MY_ROLE[r.my_role] : undefined,
    project: r.project?.title,
    ...whoBrief(r.task, names),
    next_task_at: r.active ? zonedIso(r.next_run_at, tz) : undefined,
    last_task: r.last_task
      ? {
          number: r.last_task.number,
          status: r.last_task.status,
          url: ctx.link(`/tasks/${r.last_task.number}`),
        }
      : undefined,
    stopped_because: r.last_error ? taskErrorText(new Error(r.last_error)) : undefined,
  };
}

async function recurrenceView(ctx: ToolContext, r: Recurrence) {
  const [names, tz, tags] = await Promise.all([
    ctx.people([...draftPeople(r.task), r.owner_id]),
    ctx.timeZone(),
    loadTags(ctx, r.task),
  ]);
  return {
    ...recurrenceBrief(r, names, tz, ctx),
    schedule_rule: r.rule,
    at_time: hhmm(r.at_time),
    timezone: r.tz,
    if_previous_open: MODE_LABEL[r.mode] ?? r.mode,
    last_task_at: zonedIso(r.last_run_at, tz),
    task: draftView(r.task, names, tags),
    url: ctx.link("/tasks/recurring"),
  };
}

const recurrences = defineTool({
  name: "tasks_recurrences",
  section: "tasks",
  title: "Регулярные задачи",
  description: `Регулярные задачи: портал сам ставит по ним задачи по расписанию от имени того, кто завёл
    регулярную. В списке — свои (mine) и чужие действующие, где сотрудник исполнитель, соисполнитель, руководитель
    или наблюдатель. У каждой — расписание словами, кому ставится, срок, когда появится следующая задача
    (next_task_at), последняя поставленная задача, включена ли (active) и причина остановки, если портал выключил
    её сам (stopped_because). С recurrence_id — одна регулярная целиком: поля задачи (описание, чек-листы, люди с
    id) и расписание в виде для tasks_recurrence_save.`,
  input: {
    recurrence_id: zId("id регулярной задачи — показать её целиком").optional(),
    only_mine: z.boolean().default(false).describe("Только те, что завёл сам сотрудник"),
  },
  async run(a, ctx) {
    const all = await loadRecurrences(ctx);
    if (a.recurrence_id) {
      const one = all.find((r) => r.id === a.recurrence_id);
      if (!one) throw new ToolError("Регулярная задача не найдена или недоступна");
      return recurrenceView(ctx, one);
    }
    const rows = all.filter((r) => !a.only_mine || r.mine);
    const [names, tz] = await Promise.all([
      ctx.people([
        ...rows.flatMap((r) => [...draftPeople(r.task)]),
        ...rows.map((r) => r.owner_id),
      ]),
      ctx.timeZone(),
    ]);
    return {
      recurrences: rows.map((r) => recurrenceBrief(r, names, tz, ctx)),
      url: ctx.link("/tasks/recurring"),
    };
  },
});

const recurrenceSave = defineTool({
  name: "tasks_recurrence_save",
  section: "tasks",
  title: "Завести или изменить регулярную задачу",
  description: `Новая регулярная задача (без recurrence_id: нужны task с названием и schedule) или правка своей
    (recurrence_id; передавайте только то, что меняется, в task — только изменившиеся поля; чужую изменить нельзя).
    Задачи по ней портал ставит сам от имени сотрудника — он постановщик; время at_time — в его поясе. ${DRAFT_HELP}
    if_previous_open — что делать, если прошлая задача ещё не выполнена. active = false — приостановить, true —
    возобновить (следующая задача — по расписанию от сегодня). first_task_numbers — только для новой: номера уже
    поставленных сотрудником задач, которые станут первыми в серии (тогда следующая появится не раньше завтра);
    так делают «Повтор» у существующей задачи — поля task возьмите из tasks_get. Файлы и картинки в регулярную
    не входят. Возвращает регулярную целиком.`,
  write: true,
  input: {
    recurrence_id: zId("id своей регулярной из tasks_recurrences — изменить её").optional(),
    task: zDraft.optional().describe("Поля задачи; при правке — только то, что меняется"),
    schedule: zRule.optional(),
    at_time: zTime.optional().describe("Во сколько появляется задача (ЧЧ:ММ; по умолчанию 09:00)"),
    if_previous_open: z
      .enum(["wait", "skip"])
      .optional()
      .describe(
        "Если прошлую ещё не выполнили: wait — ждать (новая не ставится, по умолчанию), skip — прошлую отменить и поставить новую",
      ),
    active: z.boolean().optional().describe("Включена; false — приостановить"),
    first_task_numbers: z
      .array(z.number().int().positive())
      .max(50)
      .optional()
      .describe("Номера уже поставленных задач — первые в серии (только для новой регулярной)"),
  },
  async run(a, ctx) {
    const p: Record<string, unknown> = {};
    if (a.recurrence_id) {
      if (a.first_task_numbers?.length) {
        throw new ToolError("first_task_numbers — только при создании регулярной задачи");
      }
      const current = (await loadRecurrences(ctx)).find((r) => r.id === a.recurrence_id);
      if (!current) throw new ToolError("Регулярная задача не найдена или недоступна");
      if (a.task) p.task = draftToDb(a.task, current.task);
      p.rule = a.schedule ? ruleToDb(a.schedule) : current.rule;
      p.at_time = a.at_time ?? hhmm(current.at_time);
      p.mode = a.if_previous_open ?? current.mode;
      p.active = a.active ?? current.active;
    } else {
      if (!a.task?.title) throw new ToolError("Для новой регулярной нужны поля задачи: task.title");
      if (!a.schedule) throw new ToolError("Для новой регулярной нужно расписание (schedule)");
      p.task = draftToDb(a.task);
      p.rule = ruleToDb(a.schedule);
      p.at_time = a.at_time ?? "09:00";
      p.mode = a.if_previous_open ?? "wait";
      p.active = a.active ?? true;
      if (a.first_task_numbers?.length) {
        const first = [];
        for (const n of a.first_task_numbers) first.push((await loadTask(ctx, n)).id);
        p.first_tasks = first;
      }
    }
    const id = await ctx.rpc<string>("task_recurrence_save", { p_id: a.recurrence_id ?? null, p });
    const saved = (await loadRecurrences(ctx)).find((r) => r.id === id);
    if (!saved) return { id };
    return recurrenceView(ctx, saved);
  },
});

const recurrenceDelete = defineTool({
  name: "tasks_recurrence_delete",
  section: "tasks",
  title: "Удалить регулярную задачу",
  description: `Удаляет свою регулярную задачу навсегда: новые задачи по ней больше не ставятся, уже поставленные
    остаются. Чужую удалить нельзя. Чтобы остановить на время — tasks_recurrence_save с active = false.`,
  write: true,
  destructive: true,
  input: { recurrence_id: zId("id своей регулярной из tasks_recurrences") },
  async run(a, ctx) {
    const current = (await loadRecurrences(ctx)).find((r) => r.id === a.recurrence_id);
    if (!current) throw new ToolError("Регулярная задача не найдена или недоступна");
    if (!current.mine) throw new ToolError("Это не ваша регулярная задача — удалить её нельзя");
    await ctx.rpc("task_recurrence_delete", { p_id: a.recurrence_id });
    return { deleted: true, title: current.title };
  },
});

// ================================================================ шаблоны

const TEMPLATE_FIELD_KEYS = [
  "assignee",
  "head",
  "coassignees",
  "watchers",
  "deadline",
  "project",
  "tags",
  "description",
  "checklists",
  "files",
] as const satisfies readonly TemplateField[];

const FIELD_LABEL: Record<TemplateField, string> = {
  assignee: "исполнитель",
  head: "руководитель задачи",
  coassignees: "соисполнители",
  watchers: "наблюдатели",
  deadline: "срок",
  project: "проект",
  tags: "теги",
  description: "описание",
  checklists: "чек-лист",
  files: "файлы",
};

const SCOPE_LABEL: Record<string, string> = {
  personal: "личный",
  project: "проекта",
  custom: "для выбранных (отделы, роли, люди)",
  shared: "для всех",
};

const loadTemplates = async (ctx: ToolContext) =>
  (await ctx.rpc<TaskTemplate[] | null>("task_templates_list")) ?? [];

function templateBrief(t: TaskTemplate, names: Record<string, string>) {
  return {
    id: t.id,
    name: t.name,
    scope: SCOPE_LABEL[t.scope] ?? t.scope,
    project: t.project?.title,
    about: t.description,
    task_title: t.task.title,
    task_project: t.task_project?.title,
    ...whoBrief(t.task, names),
    required: (t.required ?? []).map((k) => `${k} — ${FIELD_LABEL[k] ?? k}`),
    available: t.available
      ? undefined
      : "недоступен сотруднику (виден, потому что он ведёт шаблоны)",
    can_edit: t.can_edit || undefined,
  };
}

async function templateView(ctx: ToolContext, t: TaskTemplate) {
  const [names, tz, tags] = await Promise.all([
    ctx.people([
      ...draftPeople(t.task),
      t.created_by,
      ...t.targets.filter((x) => x.type === "user").map((x) => x.id),
    ]),
    ctx.timeZone(),
    loadTags(ctx, t.task),
  ]);
  return {
    ...templateBrief(t, names),
    created_by: t.created_by ? names[t.created_by] : undefined,
    updated_at: zonedIso(t.updated_at, tz),
    scope_key: t.scope,
    project_id: t.project_id,
    targets: t.targets.map((x) => ({
      type: x.type,
      id: x.id,
      name: x.type === "user" ? names[x.id] : undefined,
    })),
    task: draftView(t.task, names, tags),
    url: ctx.link("/tasks/templates"),
  };
}

const templates = defineTool({
  name: "tasks_templates",
  section: "tasks",
  title: "Шаблоны задач",
  description: `Шаблоны задач, доступные сотруднику: личные, шаблоны его проектов, «для выбранных» и «для всех».
    У шаблона — название, что это за шаблон и как заполнять (about), заготовка задачи (название, кому, срок) и
    обязательные поля (required), без которых задача по нему не ставится. С template_id — шаблон целиком (описание
    задачи, чек-листы, люди с id, кому открыт). Поставить задачу по шаблону — tasks_create с template_id.`,
  input: {
    template_id: zId("id шаблона — показать его целиком").optional(),
    query: z.string().max(120).optional().describe("Слова из названия или описания шаблона"),
  },
  async run(a, ctx) {
    const all = await loadTemplates(ctx);
    if (a.template_id) {
      const one = all.find((t) => t.id === a.template_id);
      if (!one) throw new ToolError("Шаблон не найден или недоступен");
      return templateView(ctx, one);
    }
    const words = (a.query ?? "").toLowerCase().replace(/ё/g, "е").split(/\s+/).filter(Boolean);
    const rows = all.filter((t) => {
      const hay = `${t.name} ${t.task.title} ${t.description ?? ""}`
        .toLowerCase()
        .replace(/ё/g, "е");
      return words.every((w) => hay.includes(w));
    });
    const names = await ctx.people(rows.flatMap((t) => [...draftPeople(t.task)]));
    return {
      templates: rows.map((t) => templateBrief(t, names)),
      url: ctx.link("/tasks/templates"),
    };
  },
});

const templateSave = defineTool({
  name: "tasks_template_save",
  section: "tasks",
  title: "Создать или изменить шаблон задачи",
  description: `Новый шаблон задачи (без template_id: нужны name и task с названием) или правка существующего
    (template_id; передавайте только то, что меняется, в task — только изменившиеся поля). scope — кому шаблон
    открыт: personal — только себе (по умолчанию); project — участникам проекта (project_id; ведут владелец и
    модераторы проекта); custom — выбранным отделам, ролям и людям (targets); shared — всем. Шаблоны custom и shared
    ведут только люди с правом «Шаблоны задач для всех»; люди и проект такого шаблона становятся доступны при
    постановке всем, кому он открыт. about — пояснение, что это за шаблон и как заполнять (Markdown, видно при
    постановке). required — поля, без которых задачу по шаблону не поставить. ${DRAFT_HELP} Файлы шаблона
    добавляют в портале (при правке они сохраняются). Возвращает шаблон целиком.`,
  write: true,
  input: {
    template_id: zId("id шаблона из tasks_templates — изменить его").optional(),
    name: z
      .string()
      .min(1)
      .max(120)
      .optional()
      .describe("Название шаблона (обязательно для нового)"),
    scope: z.enum(["personal", "project", "custom", "shared"]).optional().describe("Кому открыт"),
    project_id: zId("id проекта из tasks_projects")
      .optional()
      .describe("Проект шаблона — для scope = project (задачи по шаблону ставятся в этот проект)"),
    targets: z
      .array(
        z.object({
          type: z
            .enum(["unit", "role", "user"])
            .describe("unit — отдел с нижними, role — роль портала, user — человек"),
          id: zId("id отдела (company_structure), роли портала или человека (people_find)"),
        }),
      )
      .max(500)
      .optional()
      .describe("Кому открыт шаблон — для scope = custom (заменяется целиком)"),
    about: z
      .string()
      .max(5000)
      .nullable()
      .optional()
      .describe("Что это за шаблон и как заполнять — Markdown; null — убрать"),
    required: z
      .array(z.enum(TEMPLATE_FIELD_KEYS))
      .optional()
      .describe(
        "Обязательные поля задачи по шаблону (заменяется целиком): assignee — исполнитель, head — руководитель задачи, coassignees, watchers, deadline — срок, project, tags, description, checklists, files",
      ),
    task: zDraft.optional().describe("Заготовка задачи; при правке — только то, что меняется"),
  },
  async run(a, ctx) {
    let current: TaskTemplate | undefined;
    if (a.template_id) {
      current = (await loadTemplates(ctx)).find((t) => t.id === a.template_id);
      if (!current) throw new ToolError("Шаблон не найден или недоступен");
    } else if (!a.name || !a.task?.title) {
      throw new ToolError("Для нового шаблона нужны название (name) и поля задачи: task.title");
    }
    const scope = a.scope ?? current?.scope ?? "personal";
    const task = a.task ? draftToDb(a.task, current?.task) : (current?.task ?? { title: "" });
    const id = await ctx.rpc<string>("task_template_save", {
      p_id: a.template_id ?? null,
      p: {
        name: a.name ?? current?.name,
        scope,
        project_id: scope === "project" ? (a.project_id ?? current?.project_id) : undefined,
        description: a.about === undefined ? current?.description : a.about,
        required: a.required ?? current?.required ?? [],
        targets: scope === "custom" ? (a.targets ?? current?.targets ?? []) : undefined,
        // Файлы шаблона база оставляет только те, что пришли, — возвращаем прежние.
        task: { ...task, files: current?.task.files },
      },
    });
    const saved = (await loadTemplates(ctx)).find((t) => t.id === id);
    if (!saved) return { id };
    return templateView(ctx, saved);
  },
});

const templateDelete = defineTool({
  name: "tasks_template_delete",
  section: "tasks",
  title: "Удалить шаблон задачи",
  description: `Удаляет шаблон задач навсегда (вместе с его файлами); задачи, поставленные по нему, остаются. Личный
    удаляет его хозяин, шаблон проекта — владелец и модераторы проекта, «для выбранных» и «для всех» — люди с
    правом «Шаблоны задач для всех» (can_edit в tasks_templates).`,
  write: true,
  destructive: true,
  input: { template_id: zId("id шаблона из tasks_templates") },
  async run(a, ctx) {
    const current = (await loadTemplates(ctx)).find((t) => t.id === a.template_id);
    if (!current) throw new ToolError("Шаблон не найден или недоступен");
    await ctx.rpc("task_template_delete", { p_id: a.template_id });
    return { deleted: true, name: current.name };
  },
});

/**
 * Постановка по шаблону (tasks_create с template_id): поля шаблона, которые
 * портал подставляет в форму, — срок уже моментом времени.
 */
export async function templateDefaults(ctx: ToolContext, templateId: string) {
  const template = (await loadTemplates(ctx)).find((t) => t.id === templateId);
  if (!template) throw new ToolError("Шаблон не найден или недоступен — список в tasks_templates");
  const t = template.task;
  const deadline =
    t.deadline_days === null || t.deadline_days === undefined
      ? null
      : await offsetDeadline(ctx, t.deadline_days, t.deadline_time);
  return { task: t, deadline };
}

// ================================================================ руководителю

const subordinates = defineTool({
  name: "tasks_subordinates",
  section: "tasks",
  title: "Задачи подчинённых: сводка",
  description: `Раздел «Подчинённые»: люди подразделений, где сотрудник руководитель или заместитель (и
    подразделений ниже), и по каждому — сколько задач в работе, просрочено, на проверке и закрыто за 7 дней (он
    исполнитель). Пусто — подчинённых нет. Сами задачи человека — tasks_list со scope = team и assignee_id;
    показатели за период — tasks_team_report.`,
  input: {},
  async run(_a, ctx) {
    const rows =
      (await ctx.rpc<
        | {
            user_id: string;
            open_count: number;
            overdue_count: number;
            review_count: number;
            done_week: number;
          }[]
        | null
      >("task_subordinates")) ?? [];
    const names = await ctx.people(rows.map((r) => r.user_id));
    return {
      people: rows
        .map((r) => ({
          ...person(r.user_id, names),
          open: Number(r.open_count),
          overdue: Number(r.overdue_count),
          on_review: Number(r.review_count),
          done_last_7_days: Number(r.done_week),
        }))
        .sort((x, y) => y.overdue - x.overdue || (x.name ?? "").localeCompare(y.name ?? "", "ru")),
      url: ctx.link("/tasks/team"),
    };
  },
});

type ReportRow = {
  user_id: string;
  units: string[];
  open: number;
  overdue: number;
  review: number;
  closed: number;
  on_time: number;
  late: number;
  moves: number;
  returns: number;
};

const teamReport = defineTool({
  name: "tasks_team_report",
  section: "tasks",
  title: "Отчёт по задачам команды",
  description: `Отчёт руководителя за период (по умолчанию последние 30 дней, не больше года) по людям его
    подразделений и ниже; whole_company = true — вся компания (только «Администратор задач»). По каждому человеку
    как исполнителю: сейчас — в работе (open), просрочено (overdue), на проверке (on_review); за период — закрыто
    (closed), из них в срок и с опозданием (по моменту сдачи; задачи без срока не считаются), сколько раз сам
    переносил срок позже (deadline_moves) и сколько раз работу вернули с проверки (returns). Плюс итог по всем.`,
  input: {
    from: zDate("Начало периода").optional(),
    to: zDate("Конец периода (по умолчанию сегодня)").optional(),
    whole_company: z
      .boolean()
      .default(false)
      .describe("Вся компания — только с правом «Администратор задач»"),
  },
  async run(a, ctx) {
    const report = await ctx.rpc<{
      from: string;
      to: string;
      can_all: boolean;
      all: boolean;
      units: { id: string; name: string }[];
      people: ReportRow[];
    }>("task_team_report", { p: { from: a.from, to: a.to, all: a.whole_company } });
    if (a.whole_company && !report?.all) {
      throw new ToolError("Отчёт по всей компании — только с правом «Администратор задач»");
    }
    const rows = report?.people ?? [];
    const names = await ctx.people(rows.map((r) => r.user_id));
    const unitName = new Map((report?.units ?? []).map((u) => [u.id, u.name]));
    const num = (r: ReportRow) => ({
      open: Number(r.open),
      overdue: Number(r.overdue),
      on_review: Number(r.review),
      closed: Number(r.closed),
      closed_on_time: Number(r.on_time),
      closed_late: Number(r.late),
      deadline_moves: Number(r.moves),
      returns: Number(r.returns),
    });
    const total = rows.reduce(
      (sum, r) => {
        const n = num(r);
        for (const k of Object.keys(sum) as (keyof typeof sum)[]) sum[k] += n[k];
        return sum;
      },
      {
        open: 0,
        overdue: 0,
        on_review: 0,
        closed: 0,
        closed_on_time: 0,
        closed_late: 0,
        deadline_moves: 0,
        returns: 0,
      },
    );
    return {
      period: { from: report?.from, to: report?.to },
      scope: report?.all ? "вся компания" : "подчинённые сотрудника",
      total: { people: rows.length, ...total },
      people: rows
        .map((r) => ({
          ...person(r.user_id, names),
          units: (r.units ?? []).map((id) => unitName.get(id) ?? id),
          ...num(r),
        }))
        .sort((x, y) => y.overdue - x.overdue || (x.name ?? "").localeCompare(y.name ?? "", "ru")),
      url: ctx.link("/tasks/team"),
    };
  },
});

const bulk = defineTool({
  name: "tasks_bulk",
  section: "tasks",
  title: "Массовое действие над задачами",
  description: `Одно действие сразу над несколькими задачами (до 100 за вызов) — как отметить задачи галочками в
    списке: сменить исполнителя (assignee_id — прежний остаётся наблюдателем), срок (deadline; null — снять),
    проект (project_id; null — убрать из проекта), срочность, завершить (status = complete) или отменить (cancel).
    Можно несколько изменений сразу. Права проверяются у каждой задачи отдельно, как при одиночном действии:
    что не получилось — в failed с причиной, остальные выполняются. reason — причина (переноса срока, передачи,
    отмены): обязательна, если исполнитель сам переносит срок. Участники задач получают обычные уведомления.`,
  write: true,
  input: {
    numbers: z.array(zNumber).min(1).max(100).describe("Номера задач"),
    assignee_id: zId("Новый исполнитель (id из people_find)").optional(),
    deadline: z
      .string()
      .refine((v) => !Number.isNaN(Date.parse(v)), "нужен момент времени ISO 8601 со смещением")
      .nullable()
      .optional()
      .describe(
        "Новый срок — ISO 8601 со смещением (2026-12-25T18:00:00+03:00); null — снять срок",
      ),
    project_id: zId("id проекта из tasks_projects")
      .nullable()
      .optional()
      .describe("Перенести в проект; null — убрать из проекта"),
    urgent: z.boolean().optional().describe("Срочные"),
    status: z
      .enum(["complete", "cancel"])
      .optional()
      .describe("complete — завершить, cancel — отменить"),
    reason: z.string().max(500).optional().describe("Причина — попадает в историю задач"),
  },
  async run(a, ctx) {
    const p: Record<string, unknown> = {};
    if (a.assignee_id !== undefined) p.assignee = a.assignee_id;
    if (a.deadline !== undefined) p.deadline = a.deadline;
    if (a.project_id !== undefined) p.project_id = a.project_id;
    if (a.urgent !== undefined) p.urgent = a.urgent;
    if (a.status !== undefined) p.status = a.status;
    if (Object.keys(p).length === 0) {
      throw new ToolError(
        "Не передано действие: assignee_id, deadline, project_id, urgent или status",
      );
    }
    const numbers = [...new Set(a.numbers)];
    const ids: string[] = [];
    const missing: number[] = [];
    for (let i = 0; i < numbers.length; i += 10) {
      const found = await Promise.all(
        numbers.slice(i, i + 10).map(async (n) => {
          const t = await ctx
            .rpc<{ id: string } | null>("task_get", { p_number: n })
            .catch(() => null);
          return { n, id: t?.id };
        }),
      );
      for (const f of found) {
        if (f.id) ids.push(f.id);
        else missing.push(f.n);
      }
    }
    const result = ids.length
      ? await ctx.rpc<{
          ok: number;
          failed: { number: number | null; title: string | null; error: string }[];
        }>("task_bulk", { p_tasks: ids, p, p_reason: a.reason ?? null })
      : { ok: 0, failed: [] };
    return {
      done: Number(result?.ok ?? 0),
      failed: [
        ...(result?.failed ?? []).map((f) => ({
          number: f.number,
          title: f.title,
          error: taskErrorText(new Error(f.error)),
        })),
        ...missing.map((n) => ({ number: n, error: "Задача не найдена или нет доступа" })),
      ],
    };
  },
});

const TRANSFER_ROLES = ["assignee", "coassignee", "creator", "head"] as const;

const transferSources = defineTool({
  name: "tasks_transfer_sources",
  section: "tasks",
  title: "Чьи задачи нужно передать",
  description: `Люди без доступа к порталу (уволенные, заблокированные), у которых остались открытые задачи, — их
    задачи стоит передать другому (tasks_transfer). Видит руководитель (своих подчинённых) и «Администратор
    задач» (всех). Пусто — передавать нечего. Задачи действующего сотрудника тоже можно передать — его id из
    people_find.`,
  input: {},
  async run(_a, ctx) {
    const rows =
      (await ctx.rpc<{ user_id: string; name: string; open: number }[] | null>(
        "task_transfer_sources",
      )) ?? [];
    return {
      people: rows.map((r) => ({ id: r.user_id, name: r.name, open_tasks: Number(r.open) })),
    };
  },
});

const transferPreview = defineTool({
  name: "tasks_transfer_preview",
  section: "tasks",
  title: "Сколько задач у сотрудника к передаче",
  description: `Перед передачей задач: сколько открытых задач у человека в каждой роли — исполнитель, соисполнитель,
    постановщик, руководитель задачи. Доступно его руководителю (или заместителю) и «Администратору задач». Сами
    задачи — tasks_list со scope = team (или company) и assignee_id / creator_id.`,
  input: { from_user_id: zId("Чьи задачи (id из people_find или tasks_transfer_sources)") },
  async run(a, ctx) {
    const c = await ctx.rpc<Record<string, number>>("task_transfer_preview", {
      p_from: a.from_user_id,
    });
    const names = await ctx.people([a.from_user_id]);
    return {
      from: person(a.from_user_id, names),
      open_tasks: {
        assignee: Number(c?.assignee ?? 0),
        coassignee: Number(c?.coassignee ?? 0),
        creator: Number(c?.creator ?? 0),
        head: Number(c?.head ?? 0),
      },
    };
  },
});

const transfer = defineTool({
  name: "tasks_transfer",
  section: "tasks",
  title: "Передать все задачи сотрудника другому",
  description: `Передаёт ВСЕ открытые задачи одного человека другому — например, при увольнении или отпуске. roles —
    в каких ролях: assignee — где он исполнитель (по умолчанию), coassignee — соисполнитель, creator — постановщик,
    head — руководитель задачи; вместе с задачами переходят его невыполненные пункты чек-листов. Может
    руководитель или заместитель человека и «Администратор задач»; новому человеку сотрудник должен иметь право
    ставить задачи. В истории каждой задачи останется «Передача задач сотрудника», новый человек получит одно
    уведомление. Отменить одним действием нельзя — сначала покажите сотруднику tasks_transfer_preview и получите
    подтверждение. Возвращает, сколько задач передано в каждой роли.`,
  write: true,
  destructive: true,
  input: {
    from_user_id: zId("Чьи задачи (id из people_find или tasks_transfer_sources)"),
    to_user_id: zId("Кому передать (id из people_find)"),
    roles: z
      .array(z.enum(TRANSFER_ROLES))
      .min(1)
      .default(["assignee"])
      .describe("В каких ролях передать"),
  },
  async run(a, ctx) {
    const c = await ctx.rpc<Record<string, number>>("task_transfer_all", {
      p_from: a.from_user_id,
      p_to: a.to_user_id,
      p_roles: a.roles,
    });
    const names = await ctx.people([a.from_user_id, a.to_user_id]);
    return {
      from: person(a.from_user_id, names),
      to: person(a.to_user_id, names),
      transferred: {
        assignee: Number(c?.assignee ?? 0),
        coassignee: Number(c?.coassignee ?? 0),
        creator: Number(c?.creator ?? 0),
        head: Number(c?.head ?? 0),
      },
    };
  },
});

export const TASK_TEAM_TOOLS: ToolDef[] = [
  recurrences,
  recurrenceSave,
  recurrenceDelete,
  templates,
  templateSave,
  templateDelete,
  subordinates,
  teamReport,
  bulk,
  transferSources,
  transferPreview,
  transfer,
];
