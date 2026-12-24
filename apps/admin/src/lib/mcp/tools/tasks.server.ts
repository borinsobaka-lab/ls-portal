import { z } from "zod/v4";

import { markdownToBlocks } from "../markdown";
import { zonedIso } from "../time";
import {
  collectIds,
  defineTool,
  ToolError,
  zDate,
  zId,
  zLimit,
  zMoment,
  type ToolDef,
} from "../tool";
import { TASK_BOARD_TOOLS } from "./tasks-boards.server";
import { TASK_CARD_TOOLS } from "./tasks-card.server";
import {
  loadTask,
  person,
  STATUS_HELP,
  STATUSES,
  taskBrief,
  taskView,
  zNumber,
  type TaskRow,
} from "./tasks-shared.server";

/**
 * «Задачи»: те же RPC, что у кнопок портала (`task_*`). Задачу инструменты
 * называют номером — он же в ссылке `/tasks/<номер>`.
 */

// ================================================================ чтение

const list = defineTool({
  name: "tasks_list",
  section: "tasks",
  title: "Список задач",
  description: `Задачи сотрудника с фильтрами — как вкладки и фильтры раздела «Задачи». По умолчанию — открытые
    задачи, где он участник. ${STATUS_HELP} Просроченной считается открытая задача с прошедшим сроком (overdue).
    Ответ — строки с номером, названием, статусом, сроком в поясе сотрудника, людьми и ссылкой; has_more — есть
    ещё (следующая страница — offset). Подробности одной задачи — tasks_get.`,
  input: {
    role: z
      .enum(["all", "do", "help", "assigned", "lead", "watch"])
      .default("all")
      .describe(
        "Кем сотрудник в задаче: all — любая роль, do — исполнитель («Делаю»), help — соисполнитель, assigned — постановщик («Поручил»), lead — руководитель задачи, watch — наблюдатель",
      ),
    scope: z
      .enum(["mine", "team", "company"])
      .default("mine")
      .describe(
        "mine — задачи сотрудника; team — задачи его подчинённых (он руководитель или заместитель подразделения); company — все задачи компании (только с правом «Администратор задач»)",
      ),
    statuses: z
      .array(z.enum(STATUSES))
      .optional()
      .describe("Только эти статусы; без параметра — открытые"),
    include_done: z
      .boolean()
      .default(false)
      .describe("Вместе с открытыми — завершённые и отменённые"),
    deadline: z
      .enum(["overdue", "today", "week", "none", "range"])
      .optional()
      .describe(
        "Срок: просрочены, сегодня, на этой неделе, без срока, range — между deadline_from и deadline_to",
      ),
    deadline_from: zDate("Начало периода срока (с deadline = range)").optional(),
    deadline_to: zDate("Конец периода срока (с deadline = range)").optional(),
    assignee_id: zId("Только задачи этого исполнителя (id из people_find)").optional(),
    creator_id: zId("Только задачи этого постановщика (id из people_find)").optional(),
    project_id: zId("Только задачи проекта (id из tasks_projects)").optional(),
    tag_id: zId("Только с тегом (id из tasks_tags)").optional(),
    query: z.string().max(200).optional().describe("Поиск по названию и описанию"),
    completed_from: zDate("Завершённые с этой даты").optional(),
    completed_to: zDate("Завершённые по эту дату").optional(),
    created_from: zDate("Поставленные с этой даты").optional(),
    created_to: zDate("Поставленные по эту дату").optional(),
    sort: z
      .enum(["deadline", "urgent", "created", "title", "status", "assignee", "creator"])
      .default("deadline")
      .describe("Сортировка"),
    descending: z.boolean().default(false).describe("Обратный порядок"),
    limit: zLimit(100, 30),
    offset: z
      .number()
      .int()
      .min(0)
      .default(0)
      .describe("Сколько строк пропустить (следующая страница)"),
  },
  async run(a, ctx) {
    const completed = !!(a.completed_from || a.completed_to);
    const data = await ctx.rpc<{ rows: TaskRow[]; has_more: boolean }>("task_list", {
      p: {
        role: a.role,
        scope: a.scope === "team" ? "team" : a.scope === "company" ? "all" : undefined,
        statuses: a.statuses,
        show_done: a.include_done || completed || undefined,
        deadline: a.deadline,
        deadline_from: a.deadline_from,
        deadline_to: a.deadline_to,
        assignee: a.assignee_id,
        creator: a.creator_id,
        project: a.project_id,
        tag: a.tag_id,
        q: a.query,
        completed_from: a.completed_from,
        completed_to: a.completed_to,
        created_from: a.created_from,
        created_to: a.created_to,
        sort: a.sort,
        dir: a.descending ? "desc" : undefined,
        limit: a.limit,
        offset: a.offset,
      },
    });
    const rows = data?.rows ?? [];
    const [names, tz] = await Promise.all([
      ctx.people(collectIds(rows, /^user_id$/)),
      ctx.timeZone(),
    ]);
    return {
      tasks: rows.map((t) => taskBrief(t, names, tz, ctx)),
      has_more: data?.has_more || undefined,
      next_offset: data?.has_more ? a.offset + rows.length : undefined,
    };
  },
});

const get = defineTool({
  name: "tasks_get",
  section: "tasks",
  title: "Задача целиком",
  description: `Карточка задачи по номеру: описание (Markdown), люди с id, срок, результат, чек-листы с id пунктов,
    подзадачи, файлы, свои напоминания. Картинки и файлы описания видны метками {{block:…}}. Открытие задачи
    отмечает её просмотренной — как в портале. Комментарии — tasks_comments, история — tasks_history.`,
  input: { number: zNumber },
  async run(a, ctx) {
    return taskView(ctx, await loadTask(ctx, a.number));
  },
});

const comments = defineTool({
  name: "tasks_comments",
  section: "tasks",
  title: "Комментарии задачи",
  description: `Комментарии задачи от старых к новым (последние limit). Текст — Markdown, упоминание человека —
    ссылка [@Имя](mention:id). Раньше — параметр before (created_at самого старого из полученных).`,
  input: {
    number: zNumber,
    limit: zLimit(200, 50),
    before: zMoment("Комментарии раньше этого момента").optional(),
  },
  async run(a, ctx) {
    const task = await loadTask(ctx, a.number);
    const data = await ctx.rpc<{
      items: {
        id: string;
        author_id: string;
        body: string;
        attachments: { name?: string }[];
        reply_to: { id: string; author_id: string; body: string } | null;
        created_at: string;
        edited_at: string | null;
        deleted: boolean;
      }[];
      has_more: boolean;
    }>("task_comments", { p_task: task.id, p_before: a.before ?? null, p_limit: a.limit });
    const items = data?.items ?? [];
    const [names, tz] = await Promise.all([
      ctx.people(collectIds(items, /^author_id$/)),
      ctx.timeZone(),
    ]);
    return {
      task: { number: task.number, title: task.title },
      comments: items.map((c) => ({
        id: c.id,
        author: person(c.author_id, names),
        at: zonedIso(c.created_at, tz),
        text: c.deleted ? "(комментарий удалён)" : c.body,
        edited: c.edited_at ? true : undefined,
        files: (c.attachments ?? []).map((f) => f.name),
        reply_to: c.reply_to
          ? { id: c.reply_to.id, author: names[c.reply_to.author_id], text: c.reply_to.body }
          : undefined,
      })),
      has_more: data?.has_more || undefined,
    };
  },
});

// ================================================================ действия

const zChecklists = z
  .array(
    z.object({
      title: z.string().min(1).max(200).describe("Название чек-листа"),
      items: z
        .array(
          z.object({
            text: z.string().min(1).max(500).describe("Текст пункта"),
            assignee_id: zId("Исполнитель пункта (станет соисполнителем задачи)").optional(),
          }),
        )
        .min(1)
        .max(100),
    }),
  )
  .max(10);

const create = defineTool({
  name: "tasks_create",
  section: "tasks",
  title: "Поставить задачу",
  description: `Ставит задачу от имени сотрудника — он постановщик. Исполнителям приходит уведомление. Без
    assignee_ids задача ставится самому сотруднику. Несколько исполнителей: mode = shared — одна общая задача
    (первый — исполнитель, остальные — соисполнители), separate — отдельная задача каждому. Кому сотрудник может
    ставить задачи, показывает people_find (can). Возвращает номера и ссылки поставленных задач. Файлы приложить
    нельзя — их добавляют в портале.`,
  write: true,
  input: {
    title: z.string().min(1).max(300).describe("Название задачи"),
    description: z.string().max(50_000).optional().describe("Описание — Markdown"),
    assignee_ids: z
      .array(zId("id человека из people_find"))
      .max(50)
      .optional()
      .describe("Исполнители"),
    mode: z
      .enum(["shared", "separate"])
      .default("shared")
      .describe("Как ставить нескольким исполнителям"),
    coassignee_ids: z.array(zId("id человека")).max(50).optional().describe("Соисполнители"),
    watcher_ids: z.array(zId("id человека")).max(50).optional().describe("Наблюдатели"),
    head_id: zId("Руководитель задачи — проверяет работу наравне с постановщиком").optional(),
    deadline: zMoment("Срок").optional(),
    urgent: z.boolean().default(false).describe("Срочная"),
    requires_review: z
      .boolean()
      .default(false)
      .describe(
        "Требует проверки: после «Завершить» исполнителя задача уходит постановщику на проверку",
      ),
    result_required: z
      .boolean()
      .default(false)
      .describe("Нужен результат: без текста результата не завершить"),
    project_id: zId("Проект (id из tasks_projects)").optional(),
    parent_number: z
      .number()
      .int()
      .positive()
      .optional()
      .describe("Номер родительской задачи — поставить подзадачей"),
    tag_ids: z.array(zId("id тега из tasks_tags")).max(10).optional().describe("Теги"),
    checklists: zChecklists.optional().describe("Чек-листы"),
    remind_at: zMoment("Напомнить сотруднику о задаче в этот момент").optional(),
  },
  async run(a, ctx) {
    const parent = a.parent_number ? await loadTask(ctx, a.parent_number) : null;
    const created = await ctx.rpc<{ tasks: { id: string; number: number }[] }>("task_create", {
      p: {
        title: a.title,
        description: a.description ? markdownToBlocks(a.description) : undefined,
        assignees: a.assignee_ids,
        mode: a.mode === "separate" ? "separate" : undefined,
        coassignees: a.coassignee_ids,
        watchers: a.watcher_ids,
        head: a.head_id,
        deadline: a.deadline,
        urgent: a.urgent,
        requires_review: a.requires_review,
        result_required: a.result_required,
        project_id: a.project_id,
        parent_id: parent?.id,
        tags: a.tag_ids,
        checklists: a.checklists,
        reminder: a.remind_at ? { remind_at: a.remind_at } : undefined,
      },
    });
    return {
      created: (created?.tasks ?? []).map((t) => ({
        number: t.number,
        url: ctx.link(`/tasks/${t.number}`),
      })),
    };
  },
});

const update = defineTool({
  name: "tasks_update",
  section: "tasks",
  title: "Изменить задачу",
  description: `Меняет поля задачи: название, описание, срок, срочность, «Требует проверки», «Нужен результат»,
    проект. Передавайте только то, что меняется. Описание заменяется целиком: чтобы дополнить, возьмите текущее
    из tasks_get и верните с правкой; метки {{block:…}} картинок и файлов оставьте на месте — иначе они будут
    удалены. Исполнитель переносит срок только с причиной (reason) — постановщику придёт уведомление. Люди
    задачи — tasks_set_members, статус — tasks_set_status.`,
  write: true,
  input: {
    number: zNumber,
    title: z.string().min(1).max(300).optional().describe("Новое название"),
    description: z.string().max(50_000).optional().describe("Новое описание целиком — Markdown"),
    deadline: zMoment("Новый срок").nullable().optional().describe("Новый срок; null — снять срок"),
    reason: z
      .string()
      .max(500)
      .optional()
      .describe("Причина переноса срока (обязательна исполнителю)"),
    urgent: z.boolean().optional().describe("Срочная"),
    requires_review: z.boolean().optional().describe("Требует проверки"),
    result_required: z.boolean().optional().describe("Нужен результат"),
    project_id: zId("Проект")
      .nullable()
      .optional()
      .describe("Перенести в проект; null — убрать из проекта"),
  },
  async run(a, ctx) {
    const task = await loadTask(ctx, a.number);
    const p: Record<string, unknown> = {};
    if (a.title !== undefined) p.title = a.title;
    if (a.description !== undefined)
      p.description = markdownToBlocks(a.description, task.description);
    if (a.deadline !== undefined) p.deadline = a.deadline;
    if (a.urgent !== undefined) p.urgent = a.urgent;
    if (a.requires_review !== undefined) p.requires_review = a.requires_review;
    if (a.result_required !== undefined) p.result_required = a.result_required;
    if (a.project_id !== undefined) p.project_id = a.project_id;
    if (Object.keys(p).length === 0)
      throw new ToolError("Не передано ни одного поля для изменения");
    await ctx.rpc("task_update", { p_task: task.id, p, p_reason: a.reason ?? null });
    return taskView(ctx, await loadTask(ctx, a.number));
  },
});

const setStatus = defineTool({
  name: "tasks_set_status",
  section: "tasks",
  title: "Сменить статус задачи",
  description: `Действие над задачей: start — взять в работу; complete — завершить (у задачи «Требует проверки»
    исполнитель этим сдаёт её на проверку; если нужен результат — сначала tasks_set_result); accept — принять
    работу (постановщик или руководитель задачи, статус review); return — вернуть на доработку (обязателен
    comment — что исправить); defer — отложить; cancel — отменить; reopen — возобновить завершённую или
    отменённую. Участники задачи получают уведомление.`,
  write: true,
  input: {
    number: zNumber,
    action: z
      .enum(["start", "complete", "accept", "return", "defer", "cancel", "reopen"])
      .describe("Действие"),
    comment: z.string().max(2000).optional().describe("Комментарий; обязателен для return"),
  },
  async run(a, ctx) {
    if (a.action === "return" && !a.comment?.trim()) {
      throw new ToolError("Для возврата на доработку нужен comment — что исправить");
    }
    const task = await loadTask(ctx, a.number);
    await ctx.rpc("task_set_status", {
      p_task: task.id,
      p_action: a.action,
      p_comment: a.comment ?? null,
    });
    const next = await loadTask(ctx, a.number);
    return {
      number: next.number,
      title: next.title,
      status: next.status,
      url: ctx.link(`/tasks/${next.number}`),
    };
  },
});

const commentAdd = defineTool({
  name: "tasks_comment_add",
  section: "tasks",
  title: "Написать комментарий к задаче",
  description: `Комментарий в задаче от имени сотрудника; участники задачи получат уведомление. Текст — Markdown.
    Упомянуть человека — [@Имя](mention:id), он получит «Вас упомянули». reply_to — id комментария, на который
    это ответ.`,
  write: true,
  input: {
    number: zNumber,
    text: z.string().min(1).max(10_000).describe("Текст комментария — Markdown"),
    reply_to: zId("id комментария из tasks_comments").optional(),
  },
  async run(a, ctx) {
    const task = await loadTask(ctx, a.number);
    const comment = await ctx.rpc<{ id: string }>("task_comment_add", {
      p_task: task.id,
      p_body: a.text,
      p_reply_to: a.reply_to ?? null,
      p_files: [],
      p_client_id: crypto.randomUUID(),
    });
    return { id: comment?.id, url: ctx.link(`/tasks/${task.number}?comment=${comment?.id}`) };
  },
});

export const TASK_TOOLS: ToolDef[] = [
  list,
  get,
  comments,
  create,
  update,
  setStatus,
  commentAdd,
  ...TASK_CARD_TOOLS,
  ...TASK_BOARD_TOOLS,
];
