import { z } from "zod/v4";

import {
  DEADLINE_RULE_LABEL,
  PROJECT_COLORS,
  PROJECT_KIND_LABEL,
  PROJECT_ROLE_LABEL,
  planColumnCards,
} from "@/lib/tasks/logic";
import type { Project, ProjectFull } from "@/lib/tasks/types";

import { zonedIso } from "../time";
import {
  collectIds,
  defineTool,
  ToolError,
  zId,
  zLimit,
  type ToolContext,
  type ToolDef,
} from "../tool";
import { loadTask, person, taskBrief, zNumber, type TaskRow } from "./tasks-shared.server";

/**
 * «Задачи» — проекты (каталог, участники, этапы канбана) и «Мой план»
 * (личная доска). Те же RPC, что у страниц проекта и плана
 * (`components/tasks/project-page.tsx`, `plan-board.tsx`).
 */

const zProject = zId("id проекта из tasks_projects");
const PROJECT_URL = (ctx: ToolContext, id: string) => ctx.link(`/tasks/projects/${id}`);

const VISIBILITY: Record<string, string> = {
  closed: "закрытый — видят только участники",
  open: "открытый — виден всем, вступить может любой",
};

function projectBrief(p: Project, ctx: ToolContext) {
  return {
    id: p.id,
    title: p.title,
    kind: PROJECT_KIND_LABEL[p.kind]?.toLowerCase() ?? p.kind,
    visibility: VISIBILITY[p.visibility] ?? p.visibility,
    my_role: p.my_role ? PROJECT_ROLE_LABEL[p.my_role].toLowerCase() : "не участник",
    can_manage: p.can_manage || undefined,
    members: Number(p.member_count),
    open_tasks: Number(p.open_count),
    overdue_tasks: Number(p.overdue_count) || undefined,
    archived: p.archived_at ? true : undefined,
    url: PROJECT_URL(ctx, p.id),
  };
}

async function loadProject(ctx: ToolContext, id: string): Promise<ProjectFull> {
  const project = await ctx.rpc<ProjectFull | null>("task_project_get", { p_project: id });
  if (!project) throw new ToolError("Проект не найден или закрыт");
  return project;
}

async function projectView(ctx: ToolContext, id: string) {
  const p = await loadProject(ctx, id);
  const [names, tz, units] = await Promise.all([
    ctx.people(collectIds(p.members, /^user_id$/)),
    ctx.timeZone(),
    p.unit_id
      ? ctx.rpc<{ id: string; name: string }[] | null>("company_structure")
      : Promise.resolve(null),
  ]);
  const stages = p.stages ?? [];
  return {
    ...projectBrief(p, ctx),
    description: p.description,
    color: p.color,
    deadline_rule: DEADLINE_RULE_LABEL[p.deadline_rule] ?? p.deadline_rule,
    new_tasks_require_review: p.requires_review || undefined,
    unit: p.unit_id
      ? {
          id: p.unit_id,
          name: (units ?? []).find((u) => u.id === p.unit_id)?.name,
          who: p.unit_scope === "heads" ? "только руководители" : "все сотрудники",
          with_subunits: p.with_subunits,
        }
      : undefined,
    chat_id: p.chat_id,
    created_at: zonedIso(p.created_at, tz),
    archived_at: zonedIso(p.archived_at, tz),
    stages: stages.map((s, i) => ({
      id: s.id,
      title: s.title,
      cards_order: s.sort_mode === "created" ? "по дате создания" : "по сроку",
      fixed: i === 0 || i === stages.length - 1 ? true : undefined,
    })),
    participants: (p.members ?? []).map((m) => ({
      ...person(m.user_id, names),
      role: PROJECT_ROLE_LABEL[m.role]?.toLowerCase() ?? m.role,
      from_unit: m.source === "unit" ? true : undefined,
    })),
  };
}

// ================================================================ проекты: чтение

const projects = defineTool({
  name: "tasks_projects",
  section: "tasks",
  title: "Проекты",
  description: `Проекты задач, которые видит сотрудник: где он участник и открытые проекты компании («Администратор
    задач» видит все). У проекта — id, вид (отдел, город, проект), роль сотрудника (владелец, модератор, участник
    или «не участник» — в открытый можно вступить через tasks_project_join), число участников, открытых и
    просроченных задач. Id проекта нужен для tasks_list (project_id) и tasks_create. Подробности, этапы и
    участники — tasks_project_get.`,
  input: {
    query: z.string().max(120).optional().describe("Часть названия проекта"),
    only_mine: z.boolean().default(false).describe("Только проекты, где сотрудник участник"),
    include_archived: z.boolean().default(false).describe("Вместе с проектами в архиве"),
  },
  async run(a, ctx) {
    const rows = (await ctx.rpc<Project[] | null>("task_projects_list")) ?? [];
    const q = (a.query ?? "").trim().toLowerCase();
    const shown = rows.filter(
      (p) =>
        (a.include_archived || !p.archived_at) &&
        (!a.only_mine || !!p.my_role) &&
        (!q || p.title.toLowerCase().includes(q)),
    );
    return {
      projects: shown.map((p) => projectBrief(p, ctx)),
      archived_hidden:
        rows.filter((p) => p.archived_at).length - shown.filter((p) => p.archived_at).length ||
        undefined,
    };
  },
});

const projectGet = defineTool({
  name: "tasks_project_get",
  section: "tasks",
  title: "Проект целиком",
  description: `Карточка проекта: описание (Markdown), вид, кто видит, правило переноса срока и «Требует проверки»
    для новых задач, подразделение, из которого состав собирается сам, чат проекта (chat_id), этапы канбана с id
    (первый «Входящие» и последний «Готово» — постоянные, fixed) и участники с ролями (from_unit — попал из
    подразделения, вручную не убрать). Задачи по этапам — tasks_project_board, списком — tasks_list с project_id.`,
  input: { project_id: zProject },
  async run(a, ctx) {
    return projectView(ctx, a.project_id);
  },
});

const projectBoard = defineTool({
  name: "tasks_project_board",
  section: "tasks",
  title: "Доска проекта",
  description: `Канбан проекта: этапы по порядку и в каждом — открытые задачи (номер, название, статус, срок,
    исполнитель). Задача без этапа стоит во «Входящих». Завершённые задачи (они в последнем этапе «Готово») сюда
    не входят — их отдаёт tasks_list с project_id и statuses = ["done"]. Перенести задачу в другой этап —
    tasks_set_stage. Задач в проекте больше limit — has_more: уточните через tasks_list.`,
  input: {
    project_id: zProject,
    limit: zLimit(200, 100),
  },
  async run(a, ctx) {
    const project = await loadProject(ctx, a.project_id);
    const data = await ctx.rpc<{ rows: TaskRow[]; has_more: boolean }>("task_list", {
      p: { project: a.project_id, limit: a.limit, offset: 0 },
    });
    const rows = data?.rows ?? [];
    const [names, tz] = await Promise.all([
      ctx.people(collectIds(rows, /^user_id$/)),
      ctx.timeZone(),
    ]);
    const stages = project.stages ?? [];
    const known = new Set(stages.map((s) => s.id));
    const first = stages[0]?.id ?? null;
    const stageOf = (t: TaskRow) => (t.stage_id && known.has(t.stage_id) ? t.stage_id : first);
    return {
      project: { id: project.id, title: project.title, url: PROJECT_URL(ctx, project.id) },
      stages: stages.map((s) => {
        const cards = rows
          .filter((t) => stageOf(t) === s.id)
          .sort((x, y) =>
            s.sort_mode === "created"
              ? x.created_at.localeCompare(y.created_at)
              : (x.deadline ?? "\uffff").localeCompare(y.deadline ?? "\uffff") ||
                x.created_at.localeCompare(y.created_at),
          );
        return {
          id: s.id,
          title: s.title,
          tasks: cards.map((t) => {
            const b = taskBrief(t, names, tz, ctx);
            return {
              number: b.number,
              title: b.title,
              status: b.status,
              urgent: b.urgent,
              deadline: b.deadline,
              overdue: b.overdue,
              assignee: b.assignee,
              tags: b.tags,
            };
          }),
        };
      }),
      has_more: data?.has_more || undefined,
    };
  },
});

// ================================================================ проекты: действия

const zColor = z
  .enum(PROJECT_COLORS as [string, ...string[]])
  .describe(
    "Цвет проекта: #3e63dd синий, #0d9488 бирюзовый, #16a34a зелёный, #ca8a04 жёлтый, #ea580c оранжевый, #dc2626 красный, #db2777 розовый, #7c3aed фиолетовый, #475569 серый",
  );

const projectSave = defineTool({
  name: "tasks_project_save",
  section: "tasks",
  title: "Создать или изменить проект",
  description: `Новый проект (без project_id; создать может любой сотрудник, он становится владельцем; вместе с
    проектом заводятся чат проекта и этапы «Входящие», «В планах нужно сделать», «Запланировано», «В процессе»,
    «Готово») или правка настроек существующего (project_id; владелец, модератор или «Администратор задач»;
    передавайте только то, что меняется). unit_id — подразделение оргструктуры (id из company_structure): его
    сотрудники становятся участниками сами, и новые тоже. member_ids — участники нового проекта (в существующий —
    tasks_project_members_add). Возвращает карточку проекта.`,
  write: true,
  input: {
    project_id: zId("id проекта из tasks_projects — изменить его").optional(),
    title: z.string().min(1).max(120).optional().describe("Название (обязательно для нового)"),
    description: z
      .string()
      .max(2000)
      .nullable()
      .optional()
      .describe("Описание — Markdown; null — убрать"),
    kind: z
      .enum(["project", "department", "city"])
      .optional()
      .describe("Вид: project — проект, department — отдел, city — город"),
    color: zColor.nullable().optional().describe("Цвет проекта; null — без цвета"),
    visibility: z
      .enum(["closed", "open"])
      .optional()
      .describe(
        "closed — видят только участники (по умолчанию), open — виден всем, вступить может любой",
      ),
    deadline_rule: z
      .enum(["free", "reason", "forbid"])
      .optional()
      .describe(
        "Как исполнитель переносит срок задач проекта: free — сам, reason — с причиной (по умолчанию), forbid — только постановщик",
      ),
    requires_review: z
      .boolean()
      .optional()
      .describe("Новые задачи проекта — сразу с «Требует проверки»"),
    unit_id: zId("id подразделения из company_structure")
      .nullable()
      .optional()
      .describe(
        "Подразделение, из которого собирается состав (id из company_structure); null — отвязать",
      ),
    unit_scope: z
      .enum(["all", "heads"])
      .optional()
      .describe("Кого брать из подразделения: all — всех, heads — руководителей и заместителей"),
    with_subunits: z.boolean().optional().describe("Вместе с подразделениями ниже"),
    member_ids: z
      .array(zId("id человека из people_find"))
      .max(200)
      .optional()
      .describe("Участники нового проекта"),
  },
  async run(a, ctx) {
    const p: Record<string, unknown> = {};
    if (a.project_id) {
      if (a.member_ids?.length) {
        throw new ToolError("Участников в существующий проект добавляет tasks_project_members_add");
      }
      const current = await loadProject(ctx, a.project_id);
      // База записывает название, описание и цвет как пришли — прежние подставляем сами.
      p.title = a.title ?? current.title;
      p.description = a.description === undefined ? current.description : a.description;
      p.color = a.color === undefined ? current.color : a.color;
    } else {
      if (!a.title) throw new ToolError("Для нового проекта нужно название (title)");
      p.title = a.title;
      p.description = a.description;
      p.color = a.color;
      p.members = a.member_ids;
    }
    if (a.kind !== undefined) p.kind = a.kind;
    if (a.visibility !== undefined) p.visibility = a.visibility;
    if (a.deadline_rule !== undefined) p.deadline_rule = a.deadline_rule;
    if (a.requires_review !== undefined) p.requires_review = a.requires_review;
    if (a.unit_id !== undefined) p.unit_id = a.unit_id;
    if (a.unit_scope !== undefined) p.unit_scope = a.unit_scope;
    if (a.with_subunits !== undefined) p.with_subunits = a.with_subunits;
    const id = await ctx.rpc<string>("task_project_save", { p_id: a.project_id ?? null, p });
    return projectView(ctx, id);
  },
});

const projectArchive = defineTool({
  name: "tasks_project_archive",
  section: "tasks",
  title: "Проект в архив или из архива",
  description: `Убирает проект в архив (archived = true) или возвращает из него (false). Задачи проекта остаются
    как есть; проект уходит из меню в «Архив проектов», в открытый проект в архиве нельзя вступить. Может
    владелец, модератор или «Администратор задач». Это способ закрыть проект, сохранив его задачи.`,
  write: true,
  input: {
    project_id: zProject,
    archived: z.boolean().describe("true — в архив, false — вернуть"),
  },
  async run(a, ctx) {
    await ctx.rpc("task_project_archive", { p_project: a.project_id, p_archived: a.archived });
    const p = await loadProject(ctx, a.project_id);
    return { id: p.id, title: p.title, archived: !!p.archived_at, url: PROJECT_URL(ctx, p.id) };
  },
});

const projectDelete = defineTool({
  name: "tasks_project_delete",
  section: "tasks",
  title: "Удалить проект",
  description: `Удаляет проект навсегда ВМЕСТЕ СО ВСЕМИ ЕГО ЗАДАЧАМИ (с их комментариями, файлами и историей), чатом
    проекта и перепиской в нём, этапами и шаблонами проекта. Восстановить нельзя. Может только владелец проекта
    или «Администратор задач». Чтобы закрыть проект и сохранить задачи — tasks_project_archive. Перед удалением
    покажите сотруднику, сколько задач в проекте (tasks_project_get), и получите явное подтверждение.`,
  write: true,
  destructive: true,
  input: { project_id: zProject },
  async run(a, ctx) {
    const p = await loadProject(ctx, a.project_id);
    await ctx.rpc("task_project_delete", { p_project: a.project_id });
    return { deleted: true, title: p.title };
  },
});

const projectJoin = defineTool({
  name: "tasks_project_join",
  section: "tasks",
  title: "Вступить в открытый проект",
  description: `Сотрудник становится участником открытого проекта (не в архиве): видит его задачи и чат, может
    ставить задачи в проект. В закрытый проект добавляет владелец или модератор. Выйти из проекта —
    tasks_project_member_remove со своим id.`,
  write: true,
  input: { project_id: zProject },
  async run(a, ctx) {
    await ctx.rpc("task_project_join", { p_project: a.project_id });
    const p = await loadProject(ctx, a.project_id);
    return projectBrief(p, ctx);
  },
});

async function participantsView(ctx: ToolContext, id: string) {
  const p = await loadProject(ctx, id);
  const names = await ctx.people(collectIds(p.members, /^user_id$/));
  return {
    project: { id: p.id, title: p.title, url: PROJECT_URL(ctx, p.id) },
    participants: (p.members ?? []).map((m) => ({
      ...person(m.user_id, names),
      role: PROJECT_ROLE_LABEL[m.role]?.toLowerCase() ?? m.role,
      from_unit: m.source === "unit" ? true : undefined,
    })),
  };
}

const membersAdd = defineTool({
  name: "tasks_project_members_add",
  section: "tasks",
  title: "Добавить участников проекта",
  description: `Добавляет людей в проект участниками (member) или модераторами (moderator: ведут задачи проекта как
    постановщик, правят этапы и состав). Может владелец, модератор или «Администратор задач». Новые участники
    попадают и в чат проекта. Id людей — people_find. Возвращает участников проекта.`,
  write: true,
  input: {
    project_id: zProject,
    user_ids: z.array(zId("id человека из people_find")).min(1).max(200).describe("Кого добавить"),
    role: z.enum(["member", "moderator"]).default("member").describe("Роль в проекте"),
  },
  async run(a, ctx) {
    await ctx.rpc("task_project_members_add", {
      p_project: a.project_id,
      p_users: a.user_ids,
      p_role: a.role,
    });
    return participantsView(ctx, a.project_id);
  },
});

const memberSetRole = defineTool({
  name: "tasks_project_member_set_role",
  section: "tasks",
  title: "Сменить роль участника проекта",
  description: `Меняет роль участника проекта: owner — владелец (всё, включая удаление проекта), moderator —
    модератор, member — участник. Владельца назначает и снимает только владелец или «Администратор задач»;
    модератор меняет роли участников и модераторов. У проекта должен остаться хотя бы один владелец. Возвращает
    участников проекта.`,
  write: true,
  input: {
    project_id: zProject,
    user_id: zId("Участник проекта (id из tasks_project_get)"),
    role: z.enum(["owner", "moderator", "member"]).describe("Новая роль"),
  },
  async run(a, ctx) {
    await ctx.rpc("task_project_member_set_role", {
      p_project: a.project_id,
      p_user: a.user_id,
      p_role: a.role,
    });
    return participantsView(ctx, a.project_id);
  },
});

const memberRemove = defineTool({
  name: "tasks_project_member_remove",
  section: "tasks",
  title: "Убрать участника из проекта",
  description: `Убирает человека из проекта (и из чата проекта); со своим id — сотрудник выходит из проекта сам.
    Других убирает владелец, модератор (не владельца) или «Администратор задач». Участника, попавшего из
    подразделения проекта (from_unit), так не убрать — его ведёт оргструктура. Последнего владельца убрать нельзя.
    Его задачи в проекте остаются. Возвращает участников проекта.`,
  write: true,
  input: {
    project_id: zProject,
    user_id: zId("Кого убрать (id из tasks_project_get); свой id — выйти из проекта"),
  },
  async run(a, ctx) {
    const before = await loadProject(ctx, a.project_id);
    if (!(before.members ?? []).some((m) => m.user_id === a.user_id)) {
      throw new ToolError("Этого человека нет среди участников проекта");
    }
    await ctx.rpc("task_project_member_remove", { p_project: a.project_id, p_user: a.user_id });
    if (a.user_id === ctx.userId) return { left: true, project: before.title };
    return participantsView(ctx, a.project_id);
  },
});

// ================================================================ этапы канбана

async function stagesView(ctx: ToolContext, id: string) {
  const p = await loadProject(ctx, id);
  const stages = p.stages ?? [];
  return {
    project: { id: p.id, title: p.title, url: PROJECT_URL(ctx, p.id) },
    stages: stages.map((s, i) => ({
      id: s.id,
      title: s.title,
      cards_order: s.sort_mode === "created" ? "по дате создания" : "по сроку",
      fixed: i === 0 || i === stages.length - 1 ? true : undefined,
    })),
  };
}

const stageSave = defineTool({
  name: "tasks_stage_save",
  section: "tasks",
  title: "Добавить или изменить этап проекта",
  description: `Этап канбана проекта: новый (без stage_id, нужен title; встаёт перед «Готово», до 20 этапов) или
    правка существующего (stage_id): новое название и порядок карточек в этапе (cards_order: deadline — по сроку,
    created — по дате создания). Первый этап «Входящие» и последний «Готово» постоянные — их нельзя
    переименовать, только сменить порядок карточек. Может владелец, модератор или «Администратор задач».
    Возвращает этапы проекта.`,
  write: true,
  input: {
    project_id: zProject,
    stage_id: zId("id этапа из tasks_project_get — изменить его").optional(),
    title: z.string().min(1).max(60).optional().describe("Название этапа (обязательно для нового)"),
    cards_order: z.enum(["deadline", "created"]).optional().describe("Порядок карточек в этапе"),
  },
  async run(a, ctx) {
    if (!a.stage_id && !a.title) throw new ToolError("Для нового этапа нужно название (title)");
    if (a.stage_id && a.title === undefined && a.cards_order === undefined) {
      throw new ToolError("Не передано, что изменить: title или cards_order");
    }
    let id = a.stage_id ?? null;
    if (a.stage_id) {
      const project = await loadProject(ctx, a.project_id);
      if (!(project.stages ?? []).some((s) => s.id === a.stage_id)) {
        throw new ToolError("В этом проекте нет такого этапа — id этапов в tasks_project_get");
      }
    }
    if (a.title !== undefined) {
      id = await ctx.rpc<string>("task_stage_save", {
        p_project: a.project_id,
        p_id: a.stage_id ?? null,
        p_title: a.title,
      });
    }
    if (a.cards_order !== undefined && id) {
      await ctx.rpc("task_stage_sort", { p_id: id, p_mode: a.cards_order });
    }
    return { stage_id: id, ...(await stagesView(ctx, a.project_id)) };
  },
});

const stageDelete = defineTool({
  name: "tasks_stage_delete",
  section: "tasks",
  title: "Удалить этап проекта",
  description: `Удаляет этап канбана проекта; его задачи переезжают в первый этап «Входящие» (сами задачи не
    удаляются). «Входящие» и «Готово» удалить нельзя. Может владелец, модератор или «Администратор задач».
    Возвращает оставшиеся этапы.`,
  write: true,
  destructive: true,
  input: {
    project_id: zProject,
    stage_id: zId("id этапа из tasks_project_get"),
  },
  async run(a, ctx) {
    const project = await loadProject(ctx, a.project_id);
    if (!(project.stages ?? []).some((s) => s.id === a.stage_id)) {
      throw new ToolError("В этом проекте нет такого этапа — id этапов в tasks_project_get");
    }
    await ctx.rpc("task_stage_delete", { p_id: a.stage_id });
    return stagesView(ctx, a.project_id);
  },
});

const stagesReorder = defineTool({
  name: "tasks_stages_reorder",
  section: "tasks",
  title: "Порядок этапов проекта",
  description: `Расставляет этапы канбана проекта: stage_ids — id своих этапов слева направо. «Входящие» всегда
    остаются первыми, «Готово» — последним, их можно не передавать. Может владелец, модератор или «Администратор
    задач». Возвращает этапы проекта.`,
  write: true,
  input: {
    project_id: zProject,
    stage_ids: z
      .array(zId("id этапа из tasks_project_get"))
      .min(1)
      .max(20)
      .describe("Этапы в новом порядке"),
  },
  async run(a, ctx) {
    await ctx.rpc("task_stages_reorder", { p_project: a.project_id, p_ids: a.stage_ids });
    return stagesView(ctx, a.project_id);
  },
});

const setStage = defineTool({
  name: "tasks_set_stage",
  section: "tasks",
  title: "Перенести задачу в этап проекта",
  description: `Переносит задачу проекта в другой этап его канбана (как перетаскивание карточки). Может постановщик,
    руководитель, исполнитель и соисполнитель. Этап статус не меняет, кроме одного случая: новая задача,
    перенесённая из «Входящих» в рабочий этап (не «Готово»), становится «В работе». Завершить задачу —
    tasks_set_status (она сама уйдёт в «Готово»). Id этапов — tasks_project_get проекта задачи.`,
  write: true,
  input: {
    number: zNumber,
    stage_id: zId("id этапа проекта задачи (tasks_project_get)"),
  },
  async run(a, ctx) {
    const task = await loadTask(ctx, a.number);
    if (!task.project_id) throw new ToolError("Задача не в проекте — этапов у неё нет");
    await ctx.rpc("task_set_stage", { p_task: task.id, p_stage: a.stage_id });
    const [next, project] = await Promise.all([
      loadTask(ctx, a.number),
      loadProject(ctx, task.project_id),
    ]);
    return {
      number: next.number,
      title: next.title,
      status: next.status,
      stage: (project.stages ?? []).find((s) => s.id === next.stage_id)?.title,
      project: project.title,
      url: ctx.link(`/tasks/${next.number}`),
    };
  },
});

// ================================================================ «Мой план»

const PLAN_COLORS = [
  "green",
  "yellow",
  "orange",
  "red",
  "purple",
  "blue",
  "sky",
  "lime",
  "pink",
  "gray",
] as const;

type PlanCard = {
  column_id: string | null;
  sort_order: number;
  added: boolean;
  returned?: { comment: string | null; at: string } | null;
  task: TaskRow;
};
type Plan = {
  columns: { id: string; title: string; color?: string | null }[];
  cards: PlanCard[];
};

const PLAN_HELP = `«Мой план» — личная доска сотрудника: на ней сами появляются задачи, где он исполнитель или
  соисполнитель. Этапы: «Входящие» (постоянный, column_id = null), свои этапы сотрудника, «На проверке» (сданные
  задачи, не двигаются) и «Готово» (завершённые). Доску видит только сам сотрудник; статус и срок задачи она не
  меняет.`;

/** Карточки плана с колонкой, которой уже нет, стоят во «Входящих» — как на доске портала. */
function normalizePlan(plan: Plan): Plan {
  const known = new Set(plan.columns.map((c) => c.id));
  return {
    ...plan,
    cards: plan.cards.map((c) =>
      c.column_id && !known.has(c.column_id) ? { ...c, column_id: null } : c,
    ),
  };
}

async function loadPlan(ctx: ToolContext): Promise<Plan> {
  const plan = await ctx.rpc<Plan | null>("task_plan_get");
  return normalizePlan({ columns: plan?.columns ?? [], cards: plan?.cards ?? [] });
}

async function planView(ctx: ToolContext, plan: Plan) {
  const [names, tz] = await Promise.all([
    ctx.people(collectIds(plan.cards, /^user_id$/)),
    ctx.timeZone(),
  ]);
  const card = (c: PlanCard) => {
    const b = taskBrief(c.task, names, tz, ctx);
    return {
      number: b.number,
      title: b.title,
      status: b.status,
      urgent: b.urgent,
      deadline: b.deadline,
      overdue: b.overdue,
      project: b.project,
      creator: b.creator,
      my_roles: b.my_roles,
      returned_for_rework: c.returned ? (c.returned.comment ?? true) : undefined,
      added_manually: c.added || undefined,
      comments_new: b.comments_new,
      url: b.url,
    };
  };
  const open = plan.cards.filter((c) => c.task.status !== "done" && c.task.status !== "review");
  const review = plan.cards.filter((c) => c.task.status === "review");
  const done = plan.cards.filter((c) => c.task.status === "done");
  return {
    stages: [
      {
        column_id: null,
        title: "Входящие",
        fixed: true,
        cards: planColumnCards(open, null).map(card),
      },
      ...plan.columns.map((col) => ({
        column_id: col.id,
        title: col.title,
        color: col.color,
        cards: planColumnCards(open, col.id).map(card),
      })),
      ...(review.length ? [{ title: "На проверке", fixed: true, cards: review.map(card) }] : []),
      {
        title: "Готово",
        fixed: true,
        cards: done.map(card),
        has_more: done.length >= 50 ? "ещё завершённые — tasks_plan_done" : undefined,
      },
    ],
    url: ctx.link("/tasks/plan"),
  };
}

const plan = defineTool({
  name: "tasks_plan",
  section: "tasks",
  title: "Мой план",
  description: `${PLAN_HELP} Возвращает этапы по порядку с карточками сверху вниз: номер, название, статус, срок,
    проект, постановщик; returned_for_rework — задачу вернули на доработку (комментарий постановщика). В «Готово»
    — последние 50 завершённых, дальше — tasks_plan_done. Перенести карточку — tasks_plan_move.`,
  input: {},
  async run(_a, ctx) {
    return planView(ctx, await loadPlan(ctx));
  },
});

const planDone = defineTool({
  name: "tasks_plan_done",
  section: "tasks",
  title: "Мой план: завершённые",
  description: `Завершённые задачи «Моего плана» (этап «Готово») от недавних к давним, постранично: offset — сколько
    пропустить (tasks_plan уже отдал первые 50). has_more — есть ещё.`,
  input: {
    offset: z.number().int().min(0).default(50).describe("Сколько завершённых пропустить"),
    limit: zLimit(200, 50),
  },
  async run(a, ctx) {
    const data = await ctx.rpc<{ cards: PlanCard[]; has_more: boolean }>("task_plan_done", {
      p_offset: a.offset,
      p_limit: a.limit,
    });
    const cards = data?.cards ?? [];
    const [names, tz] = await Promise.all([
      ctx.people(collectIds(cards, /^user_id$/)),
      ctx.timeZone(),
    ]);
    return {
      done: cards.map((c) => {
        const b = taskBrief(c.task, names, tz, ctx);
        return {
          number: b.number,
          title: b.title,
          completed_at: b.completed_at,
          project: b.project,
          creator: b.creator,
          url: b.url,
        };
      }),
      has_more: data?.has_more || undefined,
      next_offset: data?.has_more ? a.offset + cards.length : undefined,
    };
  },
});

const planMove = defineTool({
  name: "tasks_plan_move",
  section: "tasks",
  title: "Мой план: перенести карточку",
  description: `Переносит карточку задачи на личной доске сотрудника в другой этап или на другое место в этапе.
    column_id — id своего этапа из tasks_plan; null — «Входящие». before_number — номер задачи того же этапа, перед
    которой встать; без него — в конец этапа. Новая задача, перенесённая из «Входящих» в свой этап, становится
    «В работе» (постановщик увидит смену статуса). Завершённые и сданные на проверку карточки не двигаются.
    Возвращает доску.`,
  write: true,
  input: {
    number: zNumber,
    column_id: zId("id своего этапа из tasks_plan")
      .nullable()
      .describe("Этап: id из tasks_plan; null — «Входящие»"),
    before_number: z
      .number()
      .int()
      .positive()
      .optional()
      .describe("Номер задачи этого этапа, перед которой поставить карточку"),
  },
  async run(a, ctx) {
    const current = await loadPlan(ctx);
    const card = current.cards.find((c) => Number(c.task.number) === a.number);
    if (!card) {
      throw new ToolError(
        "Этой задачи нет в «Моём плане»: на доске — задачи, где сотрудник исполнитель или соисполнитель",
      );
    }
    if (card.task.status === "done" || card.task.status === "review") {
      throw new ToolError("Завершённые и сданные на проверку карточки не двигаются");
    }
    if (a.column_id && !current.columns.some((c) => c.id === a.column_id)) {
      throw new ToolError("У сотрудника нет такого этапа — id этапов в tasks_plan");
    }
    const open = current.cards.filter(
      (c) => c.task.status !== "done" && c.task.status !== "review",
    );
    const ids = planColumnCards(open, a.column_id)
      .map((c) => c.task.id)
      .filter((id) => id !== card.task.id);
    let at = -1;
    if (a.before_number) {
      const before = open.find((c) => Number(c.task.number) === a.before_number);
      at = before ? ids.indexOf(before.task.id) : -1;
      if (at < 0) throw new ToolError("Задачи before_number нет в этом этапе");
    }
    if (at < 0) ids.push(card.task.id);
    else ids.splice(at, 0, card.task.id);
    await ctx.rpc("task_plan_place", { p_column: a.column_id, p_tasks: ids });
    return planView(ctx, await loadPlan(ctx));
  },
});

const planRemove = defineTool({
  name: "tasks_plan_remove",
  section: "tasks",
  title: "Мой план: убрать добавленную карточку",
  description: `Убирает с личной доски карточку задачи, которую сотрудник когда-то добавил в план вручную
    (added_manually в tasks_plan) — сама задача не меняется. Задачи, где он исполнитель или соисполнитель, с доски
    не убираются: для них это лишь возврат карточки во «Входящие».`,
  write: true,
  input: { number: zNumber },
  async run(a, ctx) {
    const current = await loadPlan(ctx);
    const card = current.cards.find((c) => Number(c.task.number) === a.number);
    if (!card) throw new ToolError("Этой задачи нет в «Моём плане»");
    await ctx.rpc("task_plan_remove", { p_task: card.task.id });
    return { number: a.number, removed: card.added, moved_to_inbox: !card.added };
  },
});

async function planColumnsView(ctx: ToolContext) {
  const p = await loadPlan(ctx);
  return {
    columns: p.columns.map((c) => ({
      column_id: c.id,
      title: c.title,
      color: c.color,
      cards: p.cards.filter(
        (x) => x.column_id === c.id && x.task.status !== "done" && x.task.status !== "review",
      ).length,
    })),
    url: ctx.link("/tasks/plan"),
  };
}

const planColumnSave = defineTool({
  name: "tasks_plan_column_save",
  section: "tasks",
  title: "Мой план: добавить или изменить этап",
  description: `Свой этап личной доски: новый (без column_id, нужен title; до 10 этапов, встаёт последним из своих)
    или новое название и цвет существующего (column_id из tasks_plan). color = null — без цвета. «Входящие», «На
    проверке» и «Готово» — постоянные, их не изменить. Возвращает свои этапы.`,
  write: true,
  input: {
    column_id: zId("id своего этапа из tasks_plan — изменить его").optional(),
    title: z.string().min(1).max(40).optional().describe("Название этапа (обязательно для нового)"),
    color: z.enum(PLAN_COLORS).nullable().optional().describe("Цвет полоски этапа; null — убрать"),
  },
  async run(a, ctx) {
    if (!a.column_id && !a.title) throw new ToolError("Для нового этапа нужно название (title)");
    if (a.column_id && a.title === undefined && a.color === undefined) {
      throw new ToolError("Не передано, что изменить: title или color");
    }
    let id = a.column_id ?? null;
    if (a.title !== undefined) {
      id = await ctx.rpc<string>("task_plan_column_save", {
        p_id: a.column_id ?? null,
        p_title: a.title,
      });
    }
    if (a.color !== undefined && id) {
      await ctx.rpc("task_plan_column_color", { p_id: id, p_color: a.color });
    }
    return { column_id: id, ...(await planColumnsView(ctx)) };
  },
});

const planColumnDelete = defineTool({
  name: "tasks_plan_column_delete",
  section: "tasks",
  title: "Мой план: удалить этап",
  description: `Удаляет свой этап личной доски; его карточки возвращаются во «Входящие» (задачи не меняются).
    Возвращает оставшиеся свои этапы.`,
  write: true,
  destructive: true,
  input: { column_id: zId("id своего этапа из tasks_plan") },
  async run(a, ctx) {
    const current = await loadPlan(ctx);
    if (!current.columns.some((c) => c.id === a.column_id)) {
      throw new ToolError("У сотрудника нет такого этапа — id этапов в tasks_plan");
    }
    await ctx.rpc("task_plan_column_delete", { p_id: a.column_id });
    return planColumnsView(ctx);
  },
});

const planColumnsReorder = defineTool({
  name: "tasks_plan_columns_reorder",
  section: "tasks",
  title: "Мой план: порядок этапов",
  description: `Расставляет свои этапы личной доски: column_ids — все id своих этапов слева направо (между
    «Входящими» и «На проверке»). Возвращает свои этапы в новом порядке.`,
  write: true,
  input: {
    column_ids: z
      .array(zId("id своего этапа из tasks_plan"))
      .min(1)
      .max(10)
      .describe("Свои этапы в новом порядке"),
  },
  async run(a, ctx) {
    const current = await loadPlan(ctx);
    const own = new Set(current.columns.map((c) => c.id));
    if (a.column_ids.some((id) => !own.has(id))) {
      throw new ToolError(
        "В списке есть этап, которого у сотрудника нет, — id этапов в tasks_plan",
      );
    }
    // Не названные этапы остаются после названных в прежнем порядке.
    const rest = current.columns.map((c) => c.id).filter((id) => !a.column_ids.includes(id));
    await ctx.rpc("task_plan_columns_reorder", { p_ids: [...a.column_ids, ...rest] });
    return planColumnsView(ctx);
  },
});

export const TASK_BOARD_TOOLS: ToolDef[] = [
  projects,
  projectGet,
  projectBoard,
  projectSave,
  projectArchive,
  projectDelete,
  projectJoin,
  membersAdd,
  memberSetRole,
  memberRemove,
  stageSave,
  stageDelete,
  stagesReorder,
  setStage,
  plan,
  planDone,
  planMove,
  planRemove,
  planColumnSave,
  planColumnDelete,
  planColumnsReorder,
];
