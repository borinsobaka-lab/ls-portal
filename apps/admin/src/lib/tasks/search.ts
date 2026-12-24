/**
 * «Задачи»: фильтры в адресе и их значения. Отдельно от логики раздела
 * (logic.ts): проверка адреса маршрута (`validateSearch`) грузится с первой
 * страницей портала.
 */
import type { RoleTab, TaskFilters, TaskGroupBy, TaskSort, TaskStatus } from "./types";

export const STATUS_ORDER: TaskStatus[] = [
  "new",
  "in_progress",
  "review",
  "deferred",
  "done",
  "cancelled",
];

export const DEADLINE_FILTERS: { key: NonNullable<TaskFilters["deadline"]>; title: string }[] = [
  { key: "overdue", title: "Просрочены" },
  { key: "today", title: "Сегодня" },
  { key: "week", title: "Эта неделя" },
  { key: "none", title: "Без срока" },
  { key: "range", title: "Период" },
];

export const GROUP_OPTIONS: { key: TaskGroupBy; title: string }[] = [
  { key: "project", title: "По проекту" },
  { key: "assignee", title: "По исполнителю" },
  { key: "status", title: "По статусу" },
  { key: "deadline", title: "По сроку" },
];
/** Порядок списка — поле «Порядок» и столбцы таблицы (`column`). */
export const SORT_OPTIONS: { key: TaskSort; title: string; column?: true }[] = [
  { key: "deadline", title: "По сроку", column: true },
  { key: "urgent", title: "Срочные — первыми" },
  { key: "created", title: "Новые — первыми" },
  { key: "title", title: "По названию", column: true },
  { key: "assignee", title: "По исполнителю", column: true },
  { key: "creator", title: "По постановщику", column: true },
  { key: "status", title: "По статусу", column: true },
];
const GROUP_KEYS = new Set<TaskGroupBy>(GROUP_OPTIONS.map((g) => g.key));

const ROLE_KEYS = new Set<RoleTab>(["do", "help", "assigned", "lead", "watch", "all"]);
const STATUS_KEYS = new Set<TaskStatus>(STATUS_ORDER);
const DEADLINE_KEYS = new Set(DEADLINE_FILTERS.map((f) => f.key));
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Фильтры из адреса (`validateSearch`) — только допустимые значения. */
export function parseTaskFilters(raw: Record<string, unknown>): TaskFilters {
  const f: TaskFilters = {};
  const str = (k: string) => (typeof raw[k] === "string" ? (raw[k] as string) : undefined);
  const role = str("role");
  if (role && ROLE_KEYS.has(role as RoleTab)) f.role = role as RoleTab;
  // В адресе статусы — массивом (так их пишет роутер) или строкой через запятую.
  const status = Array.isArray(raw.status)
    ? raw.status.map(String)
    : (str("status")?.split(",") ?? []);
  const statuses = status.filter((x): x is TaskStatus => STATUS_KEYS.has(x as TaskStatus));
  if (statuses.length) f.status = statuses;
  const deadline = str("deadline");
  if (deadline && DEADLINE_KEYS.has(deadline as never))
    f.deadline = deadline as TaskFilters["deadline"];
  for (const k of ["dfrom", "dto", "cfrom", "cto", "zfrom", "zto"] as const) {
    const v = str(k);
    if (v && DAY_RE.test(v)) f[k] = v;
  }
  for (const k of ["creator", "assignee", "coassignee", "project", "tag"] as const) {
    const v = str(k);
    if (v && UUID_RE.test(v)) f[k] = v;
  }
  const q = str("q")?.slice(0, 200);
  if (q) f.q = q;
  const flag = (k: string) => raw[k] === true || raw[k] === "1" || raw[k] === 1;
  if (flag("done")) f.done = true;
  if (flag("mine")) f.mine = true;
  if (flag("all")) f.all = true;
  if (flag("team")) f.team = true;
  if (flag("urgent")) f.urgent = true;
  const sort = str("sort");
  const order = SORT_OPTIONS.find((o) => o.key === (sort ?? "deadline"));
  if (order && order.key !== "deadline") f.sort = order.key;
  if (order?.column && str("dir") === "desc") f.dir = "desc";
  const group = str("group");
  if (group && GROUP_KEYS.has(group as TaskGroupBy)) f.group = group as TaskGroupBy;
  return f;
}
