import { z } from "zod/v4";

import { eventText } from "@/lib/tasks/logic";
import type { TaskEvent } from "@/lib/tasks/types";

import { zonedIso } from "../time";
import {
  collectIds,
  defineTool,
  ToolError,
  zId,
  zLimit,
  zMoment,
  type ToolContext,
  type ToolDef,
} from "../tool";
import {
  loadTask,
  membersView,
  NOTIFY_LABEL,
  person,
  resolveTask,
  zNumber,
  zOffset,
  type TaskFull,
} from "./tasks-shared.server";

/**
 * «Задачи» — карточка задачи: люди, результат, правка и удаление комментария,
 * чек-листы, теги, напоминания, история, счётчики, удаление задачи и файла.
 * Те же RPC, что у кнопок карточки (`components/tasks/task-card.tsx`).
 */

const ref = (ctx: ToolContext, t: Pick<TaskFull, "number" | "title">) => ({
  number: t.number,
  title: t.title,
  url: ctx.link(`/tasks/${t.number}`),
});

const idsOf = (t: TaskFull, role: string) =>
  (t.members ?? []).filter((m) => m.role === role).map((m) => m.user_id);

/** Люди задачи после изменения — с именами. */
async function peopleView(ctx: ToolContext, number: number) {
  const t = await loadTask(ctx, number);
  const names = await ctx.people(collectIds(t.members, /^user_id$/));
  return { ...ref(ctx, t), ...membersView(t.members ?? [], names) };
}

/** Чек-листы задачи для ответа; `t` — уже загруженная (и поправленная на месте) задача. */
async function checklistsView(ctx: ToolContext, t: TaskFull) {
  const names = await ctx.people(collectIds(t.checklists, /^assignee_id$/));
  return {
    ...ref(ctx, t),
    checklists: (t.checklists ?? []).map((c) => ({
      id: c.id,
      title: c.title,
      items: c.items.map((i) => ({
        id: i.id,
        text: i.text,
        done: !!i.done_at,
        assignee: person(i.assignee_id, names),
      })),
    })),
  };
}

function findItem(t: TaskFull, itemId: string) {
  for (const list of t.checklists ?? []) {
    const item = list.items.find((i) => i.id === itemId);
    if (item) return { list, item };
  }
  throw new ToolError(
    "В этой задаче нет такого пункта чек-листа — id пунктов смотрите в tasks_get (checklists[].items[].id)",
  );
}

function findChecklist(t: TaskFull, checklistId: string) {
  const list = (t.checklists ?? []).find((c) => c.id === checklistId);
  if (!list) {
    throw new ToolError(
      "В этой задаче нет такого чек-листа — id чек-листов смотрите в tasks_get (checklists[].id)",
    );
  }
  return list;
}

// ================================================================ люди

const setMembers = defineTool({
  name: "tasks_set_members",
  section: "tasks",
  title: "Изменить людей задачи",
  description: `Меняет исполнителя, соисполнителей и наблюдателей задачи — может постановщик, руководитель задачи
    или руководитель подразделения участников. Передавайте только изменения: assignee_id — новый исполнитель
    (прежний уходит из задачи; чтобы он остался — добавьте его в add_watcher_ids или add_coassignee_ids),
    add_coassignee_ids и add_watcher_ids — кого добавить (человек из другой роли переходит в новую), remove_ids —
    кого убрать из соисполнителей и наблюдателей. Новому исполнителю и соисполнителям придёт уведомление. Id
    людей — people_find, нынешние участники — tasks_get. Постановщик не меняется; руководитель задачи —
    tasks_set_head. Исполнитель сам передаёт задачу другому через tasks_delegate. Возвращает людей задачи.`,
  write: true,
  input: {
    number: zNumber,
    assignee_id: zId("Новый исполнитель (id из people_find)").optional(),
    add_coassignee_ids: z
      .array(zId("id человека"))
      .max(50)
      .optional()
      .describe("Добавить соисполнителями"),
    add_watcher_ids: z
      .array(zId("id человека"))
      .max(50)
      .optional()
      .describe("Добавить наблюдателями"),
    remove_ids: z
      .array(zId("id человека"))
      .max(50)
      .optional()
      .describe("Убрать из соисполнителей и наблюдателей"),
  },
  async run(a, ctx) {
    const addCo = a.add_coassignee_ids ?? [];
    const addWatch = a.add_watcher_ids ?? [];
    const remove = new Set(a.remove_ids ?? []);
    if (!a.assignee_id && addCo.length + addWatch.length + remove.size === 0) {
      throw new ToolError("Не передано ни одного изменения");
    }
    const task = await loadTask(ctx, a.number);
    const assignee = a.assignee_id ?? idsOf(task, "assignee")[0] ?? null;
    const co = new Set(idsOf(task, "coassignee").filter((id) => !remove.has(id)));
    const watch = new Set(idsOf(task, "watcher").filter((id) => !remove.has(id)));
    for (const id of addCo) {
      co.add(id);
      watch.delete(id);
    }
    for (const id of addWatch) {
      if (!addCo.includes(id)) {
        watch.add(id);
        co.delete(id);
      }
    }
    if (assignee) {
      co.delete(assignee);
      watch.delete(assignee);
    }
    await ctx.rpc("task_set_members", {
      p_task: task.id,
      p_assignee: assignee,
      p_coassignees: [...co],
      p_watchers: [...watch],
    });
    return peopleView(ctx, a.number);
  },
});

const setHead = defineTool({
  name: "tasks_set_head",
  section: "tasks",
  title: "Назначить руководителя задачи",
  description: `Ставит или снимает руководителя задачи: у него права постановщика, он проверяет работу наравне с
    постановщиком и получает все уведомления о задаче. Руководитель — один, им не может быть исполнитель. Может
    постановщик, действующий руководитель задачи или руководитель подразделения участников. Новому руководителю
    придёт уведомление. user_id = null — снять руководителя. Возвращает людей задачи.`,
  write: true,
  input: {
    number: zNumber,
    user_id: zId("Кто станет руководителем задачи (id из people_find)")
      .nullable()
      .describe("Руководитель задачи — id из people_find; null — снять"),
  },
  async run(a, ctx) {
    const task = await resolveTask(ctx, a.number);
    await ctx.rpc("task_set_head", { p_task: task.id, p_user: a.user_id });
    return peopleView(ctx, a.number);
  },
});

const delegate = defineTool({
  name: "tasks_delegate",
  section: "tasks",
  title: "Передать задачу другому исполнителю",
  description: `Делегирует задачу: исполнителем становится другой человек, прежний исполнитель остаётся
    наблюдателем. Может постановщик, руководитель и сам исполнитель. Новому исполнителю придёт «Вам передали
    задачу», в истории останется причина. Кому сотрудник может ставить задачи — people_find (can). Возвращает
    людей задачи.`,
  write: true,
  input: {
    number: zNumber,
    user_id: zId("Новый исполнитель (id из people_find)"),
    reason: z.string().max(500).optional().describe("Причина передачи — видна в истории задачи"),
  },
  async run(a, ctx) {
    const task = await resolveTask(ctx, a.number);
    await ctx.rpc("task_delegate", {
      p_task: task.id,
      p_user: a.user_id,
      p_reason: a.reason ?? null,
    });
    return peopleView(ctx, a.number);
  },
});

const watch = defineTool({
  name: "tasks_watch",
  section: "tasks",
  title: "Наблюдать за задачей",
  description: `Сотрудник становится наблюдателем задачи, которую видит (например, задачи проекта или подчинённого),
    или перестаёт им быть: on = true — «Наблюдать», false — «Не наблюдать». Наблюдатель получает уведомления о
    задаче. Исполнителю, соисполнителю и руководителю задачи наблюдать незачем — они и так участники.`,
  write: true,
  input: {
    number: zNumber,
    on: z.boolean().describe("true — наблюдать, false — перестать"),
  },
  async run(a, ctx) {
    const task = await resolveTask(ctx, a.number);
    await ctx.rpc("task_watch", { p_task: task.id, p_on: a.on });
    const next = await loadTask(ctx, a.number);
    return { ...ref(ctx, next), watching: (next.my_roles ?? []).includes("watcher") };
  },
});

const setNotify = defineTool({
  name: "tasks_set_notify",
  section: "tasks",
  title: "Уведомления по задаче",
  description: `Уровень уведомлений сотрудника по одной задаче: all — все события, mine — только касающиеся его
    (назначили, вернули, упомянули, ответили), none — не присылать. Действует только для самого сотрудника.
    Текущий уровень — поле my_notifications в tasks_get.`,
  write: true,
  input: {
    number: zNumber,
    level: z.enum(["all", "mine", "none"]).describe("Уровень уведомлений"),
  },
  async run(a, ctx) {
    const task = await resolveTask(ctx, a.number);
    await ctx.rpc("task_set_notify", { p_task: task.id, p_level: a.level });
    return { ...ref(ctx, task), my_notifications: NOTIFY_LABEL[a.level] };
  },
});

// ================================================================ результат, комментарии

const setResult = defineTool({
  name: "tasks_set_result",
  section: "tasks",
  title: "Записать результат задачи",
  description: `Результат работы по задаче — текстом (что сделано, ссылки). Пишет исполнитель, соисполнитель,
    постановщик или руководитель. Если у задачи «Нужен результат», без него её не завершить (tasks_set_status
    complete). Пока задача не завершена, постановщик и руководитель задачи получат «Исполнитель записал
    результат». Пустая строка убирает результат.`,
  write: true,
  input: {
    number: zNumber,
    text: z.string().max(5000).describe("Текст результата; пустая строка — убрать"),
  },
  async run(a, ctx) {
    const task = await resolveTask(ctx, a.number);
    const next = await ctx.rpc<TaskFull>("task_set_result", { p_task: task.id, p_text: a.text });
    return {
      ...ref(ctx, task),
      status: next?.status,
      result: next?.result?.text ?? "(результата нет)",
    };
  },
});

const commentEdit = defineTool({
  name: "tasks_comment_edit",
  section: "tasks",
  title: "Исправить свой комментарий",
  description: `Меняет текст комментария, который написал сам сотрудник (чужие править нельзя). Текст — Markdown,
    заменяется целиком. Новым упомянутым ([@Имя](mention:id)) придёт уведомление. Id комментария —
    tasks_comments.`,
  write: true,
  input: {
    comment_id: zId("id комментария из tasks_comments"),
    text: z.string().min(1).max(10_000).describe("Новый текст комментария — Markdown"),
  },
  async run(a, ctx) {
    const c = await ctx.rpc<{ id: string; body: string; edited_at: string | null }>(
      "task_comment_edit",
      { p_id: a.comment_id, p_body: a.text },
    );
    return { id: c?.id, text: c?.body, edited: !!c?.edited_at };
  },
});

const commentDelete = defineTool({
  name: "tasks_comment_delete",
  section: "tasks",
  title: "Удалить комментарий",
  description: `Удаляет комментарий задачи: свой — любой сотрудник, чужой — постановщик или руководитель. Текст и
    файлы комментария стираются безвозвратно; если на него отвечали, в ленте останется строка «комментарий
    удалён». Id комментария — tasks_comments.`,
  write: true,
  destructive: true,
  input: { comment_id: zId("id комментария из tasks_comments") },
  async run(a, ctx) {
    await ctx.rpc("task_comment_delete", { p_id: a.comment_id });
    return { deleted: true, id: a.comment_id };
  },
});

// ================================================================ чек-листы

const checklistSave = defineTool({
  name: "tasks_checklist_save",
  section: "tasks",
  title: "Добавить или переименовать чек-лист",
  description: `Новый чек-лист в задаче (без checklist_id; сразу с пунктами — items) или новое название
    существующего (checklist_id из tasks_get). Может постановщик, руководитель, исполнитель и соисполнитель.
    Исполнитель пункта, которого нет в задаче, становится соисполнителем и получает уведомление. Чек-лист с
    пунктами создаётся целиком: отказ на любом пункте (например, этому человеку сотрудник не может ставить
    задачи) — не создано ничего, повторите с исправленными пунктами. Возвращает все чек-листы задачи с id.`,
  write: true,
  input: {
    number: zNumber,
    checklist_id: zId("id чек-листа из tasks_get — переименовать его").optional(),
    title: z.string().min(1).max(200).describe("Название чек-листа"),
    items: z
      .array(
        z.object({
          text: z.string().min(1).max(1000).describe("Текст пункта"),
          assignee_id: zId("Исполнитель пункта (id из people_find)").optional(),
        }),
      )
      .max(100)
      .optional()
      .describe("Пункты нового чек-листа (при переименовании не передаются)"),
  },
  async run(a, ctx) {
    if (a.checklist_id) {
      if (a.items?.length) {
        throw new ToolError(
          "Пункты в существующий чек-лист добавляет tasks_check_item_save — здесь только название",
        );
      }
      const task = await loadTask(ctx, a.number);
      const list = findChecklist(task, a.checklist_id);
      await ctx.rpc("task_checklist_save", {
        p_task: task.id,
        p_id: a.checklist_id,
        p_title: a.title,
      });
      list.title = a.title.trim();
      return { checklist_id: list.id, ...(await checklistsView(ctx, task)) };
    }
    const task = await resolveTask(ctx, a.number);
    // Одной транзакцией: упал пункт — нет и чек-листа (ни половины, ни дубля при повторе).
    const id = await ctx.rpc<string>("task_checklist_create", {
      p_task: task.id,
      p_title: a.title,
      p_items: (a.items ?? []).map((i) => ({ text: i.text, assignee_id: i.assignee_id ?? null })),
    });
    return { checklist_id: id, ...(await checklistsView(ctx, await loadTask(ctx, a.number))) };
  },
});

const checklistDelete = defineTool({
  name: "tasks_checklist_delete",
  section: "tasks",
  title: "Удалить чек-лист",
  description: `Удаляет чек-лист задачи со всеми пунктами и отметками — безвозвратно. Может постановщик,
    руководитель, исполнитель и соисполнитель. Возвращает оставшиеся чек-листы.`,
  write: true,
  destructive: true,
  input: {
    number: zNumber,
    checklist_id: zId("id чек-листа из tasks_get"),
  },
  async run(a, ctx) {
    const task = await loadTask(ctx, a.number);
    findChecklist(task, a.checklist_id);
    await ctx.rpc("task_checklist_delete", { p_id: a.checklist_id });
    task.checklists = task.checklists.filter((c) => c.id !== a.checklist_id);
    return checklistsView(ctx, task);
  },
});

const checkItemSave = defineTool({
  name: "tasks_check_item_save",
  section: "tasks",
  title: "Добавить или изменить пункт чек-листа",
  description: `Новый пункт в чек-листе задачи (checklist_id и text) или правка существующего (item_id; передавайте
    только то, что меняется). Исполнитель пункта (assignee_id), которого нет в задаче, становится соисполнителем;
    ему придёт «Вам пункт чек-листа». assignee_id = null — снять исполнителя пункта. Может постановщик,
    руководитель, исполнитель и соисполнитель. Отметить пункт выполненным — tasks_check_item_toggle. Возвращает
    все чек-листы задачи.`,
  write: true,
  input: {
    number: zNumber,
    checklist_id: zId("id чек-листа из tasks_get — куда добавить новый пункт").optional(),
    item_id: zId("id пункта из tasks_get — изменить его").optional(),
    text: z.string().min(1).max(1000).optional().describe("Текст пункта (обязателен для нового)"),
    assignee_id: zId("Исполнитель пункта (id из people_find)")
      .nullable()
      .optional()
      .describe("Исполнитель пункта — id из people_find; null — снять"),
  },
  async run(a, ctx) {
    const task = await loadTask(ctx, a.number);
    let checklist: string;
    let text: string;
    let assignee: string | null;
    if (a.item_id) {
      const { list, item } = findItem(task, a.item_id);
      if (a.text === undefined && a.assignee_id === undefined) {
        throw new ToolError("Не передано, что изменить: text или assignee_id");
      }
      checklist = list.id;
      text = a.text ?? item.text;
      assignee = a.assignee_id === undefined ? item.assignee_id : a.assignee_id;
    } else {
      if (!a.checklist_id || !a.text) {
        throw new ToolError(
          "Для нового пункта нужны checklist_id и text; для правки существующего — item_id",
        );
      }
      checklist = findChecklist(task, a.checklist_id).id;
      text = a.text;
      assignee = a.assignee_id ?? null;
    }
    const id = await ctx.rpc<string>("task_check_item_save", {
      p_checklist: checklist,
      p_id: a.item_id ?? null,
      p_text: text,
      p_assignee: assignee,
    });
    // Ответ собираем из уже загруженной задачи — без второго чтения карточки.
    const list = findChecklist(task, checklist);
    const saved = list.items.find((i) => i.id === id);
    if (saved) Object.assign(saved, { text: text.trim(), assignee_id: assignee });
    else
      list.items.push({
        id,
        text: text.trim(),
        assignee_id: assignee,
        done_at: null,
        done_by: null,
      });
    return { item_id: id, ...(await checklistsView(ctx, task)) };
  },
});

const checkItemToggle = defineTool({
  name: "tasks_check_item_toggle",
  section: "tasks",
  title: "Отметить пункт чек-листа",
  description: `Отмечает пункт чек-листа выполненным (done = true) или снимает отметку. Может постановщик,
    руководитель, исполнитель, соисполнитель и исполнитель самого пункта. Отметка попадает в историю задачи.
    Id пункта — tasks_get. Возвращает все чек-листы задачи.`,
  write: true,
  input: {
    number: zNumber,
    item_id: zId("id пункта из tasks_get"),
    done: z.boolean().default(true).describe("true — выполнен, false — снять отметку"),
  },
  async run(a, ctx) {
    const task = await loadTask(ctx, a.number);
    const { item } = findItem(task, a.item_id);
    await ctx.rpc("task_check_item_toggle", { p_id: a.item_id, p_done: a.done });
    item.done_at = a.done ? (item.done_at ?? new Date().toISOString()) : null;
    return checklistsView(ctx, task);
  },
});

const checkItemDelete = defineTool({
  name: "tasks_check_item_delete",
  section: "tasks",
  title: "Удалить пункт чек-листа",
  description: `Удаляет пункт чек-листа задачи — безвозвратно. Может постановщик, руководитель, исполнитель и
    соисполнитель. Возвращает все чек-листы задачи.`,
  write: true,
  destructive: true,
  input: {
    number: zNumber,
    item_id: zId("id пункта из tasks_get"),
  },
  async run(a, ctx) {
    const task = await loadTask(ctx, a.number);
    const { list } = findItem(task, a.item_id);
    await ctx.rpc("task_check_item_delete", { p_id: a.item_id });
    list.items = list.items.filter((i) => i.id !== a.item_id);
    return checklistsView(ctx, task);
  },
});

// ================================================================ теги

const TAG_COLORS = [
  "gray",
  "red",
  "orange",
  "yellow",
  "green",
  "teal",
  "blue",
  "purple",
  "pink",
] as const;

type TagInfo = {
  id: string;
  name: string;
  color: string | null;
  count: number;
  can_edit: boolean;
};

const tags = defineTool({
  name: "tasks_tags",
  section: "tasks",
  title: "Теги задач",
  description: `Все теги задач портала (общие для всех): id, название, цвет, сколько задач с тегом (tasks) и может
    ли сотрудник править или удалить тег (can_edit — тот, кто завёл, или «Администратор задач»). Id тега нужен
    для tasks_list (tag_id), tasks_create (tag_ids) и tasks_set_tags.`,
  input: {},
  async run(_a, ctx) {
    const rows = (await ctx.rpc<TagInfo[] | null>("task_tags_list")) ?? [];
    return {
      tags: rows.map((g) => ({
        id: g.id,
        name: g.name,
        color: g.color,
        tasks: Number(g.count),
        can_edit: g.can_edit || undefined,
      })),
    };
  },
});

const setTags = defineTool({
  name: "tasks_set_tags",
  section: "tasks",
  title: "Поставить теги задаче",
  description: `Добавляет и убирает теги задачи (до 10 у задачи). Может постановщик, руководитель, исполнитель и
    соисполнитель. Id тегов — tasks_tags; нужного тега нет — заведите его через tasks_tag_save. Возвращает теги
    задачи.`,
  write: true,
  input: {
    number: zNumber,
    add_tag_ids: z.array(zId("id тега из tasks_tags")).max(10).optional().describe("Добавить теги"),
    remove_tag_ids: z
      .array(zId("id тега из tasks_tags"))
      .max(10)
      .optional()
      .describe("Убрать теги"),
  },
  async run(a, ctx) {
    if (!a.add_tag_ids?.length && !a.remove_tag_ids?.length) {
      throw new ToolError("Не передано ни одного тега: add_tag_ids или remove_tag_ids");
    }
    const task = await loadTask(ctx, a.number);
    const remove = new Set(a.remove_tag_ids ?? []);
    const next = new Set((task.tags ?? []).map((g) => g.id).filter((id) => !remove.has(id)));
    for (const id of a.add_tag_ids ?? []) next.add(id);
    const saved = await ctx.rpc<TaskFull>("task_set_tags", { p_task: task.id, p_tags: [...next] });
    return {
      ...ref(ctx, task),
      tags: (saved?.tags ?? []).map((g) => ({ id: g.id, name: g.name })),
    };
  },
});

const tagSave = defineTool({
  name: "tasks_tag_save",
  section: "tasks",
  title: "Завести или изменить тег",
  description: `Новый тег задач (без tag_id; если тег с таким названием уже есть — вернётся его id) или новое
    название и цвет существующего (tag_id; правит тот, кто завёл тег, или «Администратор задач» — переименование
    видно во всех задачах с ним). Теги общие для всего портала. Название — до 40 знаков, «#» в начале не нужен.`,
  write: true,
  input: {
    tag_id: zId("id тега из tasks_tags — изменить его").optional(),
    name: z.string().min(1).max(40).optional().describe("Название тега (обязательно для нового)"),
    color: z.enum(TAG_COLORS).nullable().optional().describe("Цвет тега; null — без цвета (серый)"),
  },
  async run(a, ctx) {
    let name = a.name;
    let color: string | null | undefined = a.color;
    if (a.tag_id) {
      if (name === undefined && color === undefined) {
        throw new ToolError("Не передано, что изменить: name или color");
      }
      const all = (await ctx.rpc<TagInfo[] | null>("task_tags_list")) ?? [];
      const current = all.find((g) => g.id === a.tag_id);
      if (!current) throw new ToolError("Тег не найден — список тегов в tasks_tags");
      name ??= current.name;
      if (color === undefined) color = current.color;
    } else if (!name) {
      throw new ToolError("Для нового тега нужно название (name)");
    }
    const id = await ctx.rpc<string>("task_tag_save", {
      p_id: a.tag_id ?? null,
      p_name: name,
      p_color: color ?? null,
    });
    const saved = ((await ctx.rpc<TagInfo[] | null>("task_tags_list")) ?? []).find(
      (g) => g.id === id,
    );
    return { id, name: saved?.name ?? name, color: saved?.color, tasks: Number(saved?.count ?? 0) };
  },
});

const tagDelete = defineTool({
  name: "tasks_tag_delete",
  section: "tasks",
  title: "Удалить тег",
  description: `Удаляет тег задач совсем — он исчезает из всех задач, шаблонов и регулярных задач портала,
    безвозвратно. Может тот, кто завёл тег, или «Администратор задач» (can_edit в tasks_tags). Снять тег с одной
    задачи — tasks_set_tags.`,
  write: true,
  destructive: true,
  input: { tag_id: zId("id тега из tasks_tags") },
  async run(a, ctx) {
    const all = (await ctx.rpc<TagInfo[] | null>("task_tags_list")) ?? [];
    const tag = all.find((g) => g.id === a.tag_id);
    if (!tag) throw new ToolError("Тег не найден — возможно, уже удалён");
    await ctx.rpc("task_tag_delete", { p_id: a.tag_id });
    return { deleted: true, name: tag.name, removed_from_tasks: Number(tag.count) };
  },
});

// ================================================================ напоминания

const reminderSet = defineTool({
  name: "tasks_reminder_set",
  section: "tasks",
  title: "Напомнить о задаче",
  description: `Личное напоминание сотруднику о задаче (другим не видно): в момент remind_at или за
    before_deadline_minutes минут до срока задачи (такое напоминание переезжает вместе со сроком; у задачи должен
    быть срок). Передайте одно из двух. До 10 напоминаний на задачу. Придёт уведомлением портала. Возвращает
    напоминания сотрудника по задаче.`,
  write: true,
  input: {
    number: zNumber,
    remind_at: zMoment("Когда напомнить").optional(),
    before_deadline_minutes: z
      .number()
      .int()
      .min(1)
      .max(43_200)
      .optional()
      .describe("За сколько минут до срока напомнить (60 — за час, 1440 — за день)"),
  },
  async run(a, ctx) {
    if (!a.remind_at === !a.before_deadline_minutes) {
      throw new ToolError("Передайте одно из двух: remind_at или before_deadline_minutes");
    }
    const task = await resolveTask(ctx, a.number);
    await ctx.rpc("task_reminder_set", {
      p_task: task.id,
      p_remind_at: a.remind_at ?? null,
      p_before_minutes: a.before_deadline_minutes ?? null,
    });
    return remindersView(ctx, await loadTask(ctx, a.number));
  },
});

async function remindersView(ctx: ToolContext, t: TaskFull) {
  const tz = await ctx.timeZone();
  return {
    ...ref(ctx, t),
    my_reminders: (t.reminders ?? [])
      .filter((r) => !r.sent_at)
      .map((r) => ({
        id: r.id,
        at: zonedIso(r.remind_at, tz),
        before_deadline_minutes: r.before_minutes,
      })),
  };
}

const reminderDelete = defineTool({
  name: "tasks_reminder_delete",
  section: "tasks",
  title: "Убрать напоминание о задаче",
  description: `Убирает своё напоминание о задаче. Id напоминания — my_reminders в tasks_get. Возвращает оставшиеся
    напоминания сотрудника по задаче.`,
  write: true,
  input: {
    number: zNumber,
    reminder_id: zId("id напоминания из tasks_get (my_reminders)"),
  },
  async run(a, ctx) {
    const task = await loadTask(ctx, a.number);
    if (!(task.reminders ?? []).some((r) => r.id === a.reminder_id)) {
      throw new ToolError("У сотрудника нет такого напоминания по этой задаче");
    }
    await ctx.rpc("task_reminder_delete", { p_id: a.reminder_id });
    task.reminders = task.reminders.filter((r) => r.id !== a.reminder_id);
    return remindersView(ctx, task);
  },
});

// ================================================================ история, счётчики

/** Сколько последних событий отдаёт `task_history`. */
const HISTORY_CAP = 500;

const history = defineTool({
  name: "tasks_history",
  section: "tasks",
  title: "История задачи",
  description: `Кто и что менял в задаче, от новых событий к старым: постановка, смена статуса, срока, людей,
    проекта и стадии, отметки чек-листа, файлы, результат, теги. У события — кто (actor), когда, что произошло
    словами и причина или комментарий (reason: причина переноса срока, что исправить при возврате, причина
    передачи). has_more — есть более ранние: следующая страница — offset = next_offset. Портал хранит в выдаче
    последние 500 событий задачи. Комментарии задачи — в tasks_comments.`,
  input: {
    number: zNumber,
    limit: zLimit(500, 50),
    offset: zOffset,
  },
  async run(a, ctx) {
    const task = await resolveTask(ctx, a.number);
    const events = (await ctx.rpc<TaskEvent[] | null>("task_history", { p_task: task.id })) ?? [];
    const shown = events.slice(a.offset, a.offset + a.limit);
    const left = events.length - a.offset - shown.length;
    const [names, tz] = await Promise.all([
      ctx.people(collectIds(shown, /^(actor_id|user_id|from|to)$/)),
      ctx.timeZone(),
    ]);
    const name = (id: string) => names[id] ?? "Сотрудник";
    return {
      task: { number: task.number, title: task.title },
      has_more: left > 0 || undefined,
      next_offset: left > 0 ? a.offset + shown.length : undefined,
      // База отдаёт не больше 500 последних событий: дошли до конца выдачи — раньше могло быть ещё.
      older_not_available:
        left <= 0 && events.length >= HISTORY_CAP
          ? "показаны последние 500 событий задачи — более ранние не выдаются"
          : undefined,
      events: shown.map((e) => ({
        at: zonedIso(e.created_at, tz),
        actor: e.actor_id ? name(e.actor_id) : "Портал",
        what: eventText(e, name, tz),
        reason: e.reason,
      })),
    };
  },
});

const counters = defineTool({
  name: "tasks_counters",
  section: "tasks",
  title: "Счётчики задач",
  description: `Красные числа раздела «Задачи» у сотрудника: сколько его задач просрочено, сколько ждут его
    проверки, сколько с новыми событиями, в скольких задачах на нём невыполненный пункт чек-листа. is_leader —
    у сотрудника есть подчинённые или право «Администратор задач» (ему доступны tasks_subordinates и
    tasks_team_report). Сами задачи — tasks_list.`,
  input: {},
  async run(_a, ctx) {
    const c = await ctx.rpc<Record<string, number | boolean | null>>("task_counters");
    return {
      overdue: { count: Number(c?.overdue ?? 0), meaning: "я исполнитель, срок прошёл" },
      awaiting_my_review: {
        count: Number(c?.review ?? 0),
        as_creator: Number(c?.review_own ?? 0),
        as_task_head: Number(c?.review_lead ?? 0),
        meaning: "сданы мне на проверку (статус review)",
      },
      unseen: {
        count: Number(c?.unseen ?? 0),
        meaning: "открытые задачи с событиями, которых я ещё не видел",
      },
      my_checklist_items: {
        count: Number(c?.checklist ?? 0),
        meaning: "открытые задачи, где на мне невыполненный пункт чек-листа",
      },
      need_attention: Number(c?.badge ?? 0),
      is_leader: !!c?.leader,
      url: ctx.link("/tasks"),
    };
  },
});

// ================================================================ удаление

const remove = defineTool({
  name: "tasks_delete",
  section: "tasks",
  title: "Удалить задачу",
  description: `Удаляет задачу навсегда — с описанием, комментариями, чек-листами, файлами, историей и
    уведомлениями о ней; восстановить нельзя. Подзадачи остаются, но перестают быть подзадачами. Может только
    постановщик, руководитель задачи или руководитель подразделения участников. Если задача просто не нужна —
    лучше отменить её (tasks_set_status cancel): она останется в истории.`,
  write: true,
  destructive: true,
  input: { number: zNumber },
  async run(a, ctx) {
    const task = await resolveTask(ctx, a.number);
    await ctx.rpc("task_delete", { p_task: task.id });
    return { deleted: true, number: task.number, title: task.title };
  },
});

const fileDelete = defineTool({
  name: "tasks_file_delete",
  section: "tasks",
  title: "Убрать файл задачи",
  description: `Убирает файл из «Файлов» задачи — безвозвратно. Свой файл убирает исполнитель или соисполнитель,
    любой — постановщик и руководитель. Id файла — files в tasks_get. Добавлять файлы агент не может — это
    делают в портале. Возвращает оставшиеся файлы.`,
  write: true,
  destructive: true,
  input: {
    number: zNumber,
    file_id: zId("id файла из tasks_get (files)"),
  },
  async run(a, ctx) {
    const task = await loadTask(ctx, a.number);
    const file = (task.files ?? []).find((f) => f.id === a.file_id);
    if (!file)
      throw new ToolError("В этой задаче нет такого файла — id файлов смотрите в tasks_get");
    await ctx.rpc("task_file_delete", { p_id: a.file_id });
    return {
      ...ref(ctx, task),
      deleted: file.name,
      files: (task.files ?? [])
        .filter((f) => f.id !== a.file_id)
        .map((f) => ({ id: f.id, name: f.name })),
    };
  },
});

export const TASK_CARD_TOOLS: ToolDef[] = [
  setMembers,
  setHead,
  delegate,
  watch,
  setNotify,
  setResult,
  commentEdit,
  commentDelete,
  checklistSave,
  checklistDelete,
  checkItemSave,
  checkItemToggle,
  checkItemDelete,
  tags,
  setTags,
  tagSave,
  tagDelete,
  reminderSet,
  reminderDelete,
  history,
  counters,
  remove,
  fileDelete,
];
