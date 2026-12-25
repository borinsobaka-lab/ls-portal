import { z } from "zod/v4";

import { blocksToMarkdown } from "../markdown";
import { zonedIso } from "../time";
import { collectIds, ToolError, type ToolContext } from "../tool";

/**
 * Общее для инструментов «Задач» (`tasks.server.ts` и `tasks-*.server.ts`):
 * типы ответов RPC `task_*`, задача по номеру, вид задачи для модели (имена
 * людей, время в поясе сотрудника, ссылка), общие параметры.
 */

export type Member = { user_id: string; role: string };
export type TaskRow = {
  id: string;
  number: number;
  title: string;
  status: string;
  urgent: boolean;
  deadline: string | null;
  requires_review: boolean;
  result_required: boolean;
  has_result: boolean;
  created_at: string;
  completed_at: string | null;
  project_id: string | null;
  stage_id: string | null;
  project: { id: string; title: string } | null;
  parent_number: number | null;
  subtasks_total: number;
  subtasks_done: number;
  recurrence_id: string | null;
  tags: { id: string; name: string }[];
  members: Member[];
  my_roles: string[];
  notify: string;
  unseen: boolean;
  check_total: number;
  check_done: number;
  files_count: number;
  comments_count: number;
  comments_new: number;
  batch?: { total: number; done: number; cancelled: number; overdue: number };
};
export type TaskFull = TaskRow & {
  description: unknown;
  deadline_rule: string | null;
  result: { text: string; by: string | null; at: string | null } | null;
  parent: { number: number; title?: string; status?: string; hidden?: boolean } | null;
  subtasks: { number: number; title: string; status: string }[];
  source: { chat_id: string; seq: number } | null;
  checklists: {
    id: string;
    title: string;
    items: {
      id: string;
      text: string;
      assignee_id: string | null;
      done_at: string | null;
      done_by: string | null;
    }[];
  }[];
  files: { id: string; name: string; mime: string | null; size: number | null }[];
  reminders: {
    id: string;
    remind_at: string | null;
    before_minutes: number | null;
    sent_at: string | null;
  }[];
};

export const STATUSES = ["new", "in_progress", "review", "done", "deferred", "cancelled"] as const;
export const STATUS_HELP =
  "Статусы: new — новая, in_progress — в работе, review — на проверке у постановщика, done — завершена, deferred — отложена, cancelled — отменена.";
export const OPEN = new Set(["new", "in_progress", "deferred"]);
export const MY_ROLE: Record<string, string> = {
  creator: "постановщик",
  head: "руководитель задачи",
  assignee: "исполнитель",
  coassignee: "соисполнитель",
  watcher: "наблюдатель",
  manager: "руководитель подразделения участников",
  project: "участник проекта",
  parent: "участник родительской задачи",
};

/** Уровень уведомлений сотрудника по задаче (tasks_set_notify). */
export const NOTIFY_LABEL: Record<string, string> = {
  all: "все события",
  mine: "только касающиеся меня",
  none: "выключены",
};

export const person = (id: string | null | undefined, names: Record<string, string>) =>
  id ? { id, name: names[id] ?? "Сотрудник" } : undefined;

export function membersView(members: Member[], names: Record<string, string>) {
  const of = (role: string) =>
    members.filter((m) => m.role === role).map((m) => person(m.user_id, names));
  return {
    creator: of("creator")[0],
    head: of("head")[0],
    assignee: of("assignee")[0],
    coassignees: of("coassignee"),
    watchers: of("watcher"),
  };
}

/** Строка списка задач: коротко, с именами и ссылкой. */
export function taskBrief(t: TaskRow, names: Record<string, string>, tz: string, ctx: ToolContext) {
  const m = membersView(t.members ?? [], names);
  return {
    number: t.number,
    title: t.title,
    status: t.status,
    urgent: t.urgent || undefined,
    deadline: zonedIso(t.deadline, tz),
    overdue:
      t.deadline && OPEN.has(t.status) && Date.parse(t.deadline) < Date.now() ? true : undefined,
    project: t.project?.title,
    creator: m.creator?.name,
    head: m.head?.name,
    assignee: m.assignee?.name,
    coassignees: m.coassignees.map((p) => p?.name),
    my_roles: (t.my_roles ?? []).map((r) => MY_ROLE[r] ?? r),
    tags: (t.tags ?? []).map((g) => g.name),
    checklist: t.check_total ? `${t.check_done}/${t.check_total}` : undefined,
    subtasks: t.subtasks_total ? `${t.subtasks_done}/${t.subtasks_total}` : undefined,
    comments: t.comments_count || undefined,
    comments_new: t.comments_new || undefined,
    unseen: t.unseen || undefined,
    requires_review: t.requires_review || undefined,
    batch: t.batch ? `отдельно каждому: сдали ${t.batch.done} из ${t.batch.total}` : undefined,
    completed_at: zonedIso(t.completed_at, tz),
    url: ctx.link(`/tasks/${t.number}`),
  };
}

/**
 * Задача по номеру целиком. Агенту база не отмечает её просмотренной
 * (`task_get` смотрит на `mcp_request()`): «новое» гасит только человек.
 */
export async function loadTask(ctx: ToolContext, number: number): Promise<TaskFull> {
  const task = await ctx.rpc<TaskFull | null>("task_get", { p_number: number });
  if (!task) throw new ToolError("Задача не найдена или нет доступа");
  return task;
}

export type TaskRef = { number: number; id: string; title: string };

/** Номера → id и названия одним запросом (до 200); чего сотрудник не видит — в `missing`. */
export async function resolveTasks(
  ctx: ToolContext,
  numbers: readonly number[],
): Promise<{ found: TaskRef[]; missing: number[] }> {
  const unique = [...new Set(numbers)];
  if (unique.length === 0) return { found: [], missing: [] };
  const rows =
    (await ctx.rpc<TaskRef[] | null>("task_ids_by_numbers", { p_numbers: unique })) ?? [];
  const byNumber = new Map(rows.map((r) => [Number(r.number), { ...r, number: Number(r.number) }]));
  return {
    found: unique.flatMap((n) => byNumber.get(n) ?? []),
    missing: unique.filter((n) => !byNumber.has(n)),
  };
}

/** Задача по номеру, когда нужны только id и название (действие над задачей). */
export async function resolveTask(ctx: ToolContext, number: number): Promise<TaskRef> {
  const { found } = await resolveTasks(ctx, [number]);
  if (!found[0]) throw new ToolError("Задача не найдена или нет доступа");
  return found[0];
}

/**
 * Полный порядок из названного: названные — по порядку (без повторов и
 * чужих), остальные — следом в прежнем порядке.
 */
export function completeOrder(named: readonly string[], all: readonly string[]): string[] {
  const known = new Set(all);
  const head = [...new Set(named)].filter((id) => known.has(id));
  const taken = new Set(head);
  return [...head, ...all.filter((id) => !taken.has(id))];
}

/** Страница списка: строки и сколько осталось после неё. */
export function pageOf<T>(rows: readonly T[], offset: number, limit: number) {
  const items = rows.slice(offset, offset + limit);
  const left = Math.max(rows.length - offset - items.length, 0);
  return { items, total: rows.length, has_more: left > 0, next_offset: offset + items.length };
}

export const zOffset = z
  .number()
  .int()
  .min(0)
  .default(0)
  .describe("Сколько строк пропустить (следующая страница)");

export async function taskView(ctx: ToolContext, t: TaskFull) {
  const [names, tz] = await Promise.all([
    ctx.people(collectIds(t, /^(user_id|assignee_id|done_by|by|uploaded_by|created_by)$/)),
    ctx.timeZone(),
  ]);
  return {
    ...taskBrief(t, names, tz, ctx),
    ...membersView(t.members ?? [], names),
    id: t.id,
    project_id: t.project_id,
    stage_id: t.stage_id,
    my_notifications: NOTIFY_LABEL[t.notify] ?? t.notify,
    created_at: zonedIso(t.created_at, tz),
    description: blocksToMarkdown(t.description),
    result_required: t.result_required || undefined,
    result: t.result
      ? { text: t.result.text, by: names[t.result.by ?? ""], at: zonedIso(t.result.at, tz) }
      : undefined,
    deadline_rule:
      t.deadline_rule === "reason"
        ? "исполнитель переносит срок только с причиной"
        : t.deadline_rule === "forbid"
          ? "срок меняет только постановщик"
          : undefined,
    recurring: t.recurrence_id ? true : undefined,
    parent: t.parent ?? undefined,
    subtasks_list: t.subtasks,
    from_chat_message: t.source ?? undefined,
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
    files: (t.files ?? []).map((f) => ({ id: f.id, name: f.name, type: f.mime, size: f.size })),
    my_reminders: (t.reminders ?? [])
      .filter((r) => !r.sent_at)
      .map((r) => ({
        id: r.id,
        at: zonedIso(r.remind_at, tz),
        before_deadline_minutes: r.before_minutes,
      })),
  };
}

export const zNumber = z
  .number()
  .int()
  .positive()
  .describe("Номер задачи — поле number из tasks_list, он же в ссылке /tasks/<номер>");
