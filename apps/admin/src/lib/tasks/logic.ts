/**
 * Логика задач без React: подписи, кто что может (зеркало проверок базы —
 * task_set_status, task_update), сроки в поясе человека (TASKS_CHATS_PLAN.md,
 * 4.4: срок — момент времени, «день» — в поясе человека, не по Тбилиси),
 * быстрые сроки по рабочим дням, колонки «Сроков», подписи истории.
 */
import { paletteHex } from "@/lib/palette";
import type { StatusTone } from "@/components/ui/status-chip-styles";
import { nextSort, type TableSort } from "@/lib/table-sort";

import type { NewTask } from "./data";
import { SORT_OPTIONS, STATUS_ORDER } from "./search";
import { dayKind, type DayKind } from "./work-calendar";
import type {
  DeadlineRule,
  ProjectBrief,
  ProjectRole,
  RecurrenceRule,
  RoleTab,
  TaskAncestor,
  TaskEvent,
  TaskFilters,
  TaskFull,
  TaskGroupBy,
  TaskRole,
  TaskRow,
  TaskSort,
  TaskStatus,
} from "./types";

// ---- Подписи ------------------------------------------------------------------

export const STATUS_LABEL: Record<TaskStatus, string> = {
  new: "Новая",
  in_progress: "В работе",
  review: "На проверке",
  done: "Завершена",
  deferred: "Отложена",
  cancelled: "Отменена",
};

/** Цвета статусов (решение владельца 2026-12-18): новая — голубая, в работе —
 *  фиолетовая, отложена — оранжевая, завершена — зелёная, отменена — красная. */
export const STATUS_TONE: Record<TaskStatus, StatusTone> = {
  new: "sky",
  in_progress: "violet",
  review: "warning",
  done: "positive",
  deferred: "orange",
  cancelled: "negative",
};

const ROLE_LABEL: Record<TaskRole, string> = {
  creator: "Постановщик",
  head: "Руководитель задачи",
  assignee: "Исполнитель",
  coassignee: "Соисполнитель",
  watcher: "Наблюдатель",
  manager: "Руководитель участника",
  project: "Участник проекта",
  parent: "Участник родительской задачи",
};

export const PROJECT_ROLE_LABEL: Record<ProjectRole, string> = {
  owner: "Владелец",
  moderator: "Модератор",
  member: "Участник",
};

export const DEADLINE_RULE_LABEL: Record<DeadlineRule, string> = {
  free: "Срок: исполнитель переносит сам",
  reason: "Срок: исполнитель переносит, указав причину",
  forbid: "Срок переносит только постановщик",
};

/**
 * Цвет иконки проекта в тёмном меню: чуть светлее самого цвета — тёмные
 * (синий, серый) на фоне меню терялись.
 */
export const projectMenuColor = (color: string | null) =>
  color ? `color-mix(in oklab, ${color} 72%, white)` : "#94a3b8";

/** Цвет нового проекта: у проекта хранится сам #rrggbb из палитры. */
export const DEFAULT_PROJECT_COLOR: string = paletteHex("blue")!;

const WEEKDAY_SHORT = ["пн", "вт", "ср", "чт", "пт", "сб", "вс"];

/** «Каждый день в 09:00», «По пн, ср в 10:00», «Через 2 дня после закрытия». */
/** Числа месяца правила «Каждый месяц»: новые — `monthdays`, старые — `monthday`. */
export function ruleMonthdays(rule: { monthdays?: number[]; monthday?: number }): number[] {
  const days = rule.monthdays?.length ? rule.monthdays : [rule.monthday ?? 1];
  return [...new Set(days)].sort((a, b) => a - b);
}

export function recurrenceText(rule: RecurrenceRule, time: string): string {
  const at = `в ${hhmm(time)}`;
  switch (rule.freq) {
    case "daily":
      return `Каждый день ${at}`;
    case "workdays":
      return `По рабочим дням ${at}`;
    case "weekly":
      return `По ${[...rule.weekdays]
        .sort()
        .map((d) => WEEKDAY_SHORT[d - 1])
        .join(", ")} ${at}`;
    case "monthly":
      return `Каждый месяц ${ruleMonthdays(rule).join(", ")}-го ${at}`;
    case "after_close":
      return rule.after_days === 0
        ? `В день выполнения прошлой, ${at}`
        : `Через ${rule.after_days} ${plural(rule.after_days, "день", "дня", "дней")} после выполнения прошлой, ${at}`;
  }
}

/** «Все» — первая и по умолчанию (решение владельца 2026-12-17). */
export const ROLE_TABS: { key: RoleTab; title: string; hint: string }[] = [
  { key: "all", title: "Все", hint: "Все мои задачи" },
  { key: "do", title: "Делаю", hint: "Я исполнитель" },
  { key: "help", title: "Помогаю", hint: "Я соисполнитель" },
  { key: "assigned", title: "Поручил", hint: "Я постановщик, исполнитель — другой" },
  { key: "lead", title: "Руковожу", hint: "Я руководитель задачи" },
  { key: "watch", title: "Наблюдаю", hint: "Я наблюдатель" },
];

/** Напоминание себе: в момент срока или за N минут до него. */
export const REMINDER_OPTIONS: { value: string; label: string }[] = [
  { value: "none", label: "Не напоминать" },
  { value: "0", label: "В момент срока" },
  { value: "15", label: "За 15 минут" },
  { value: "60", label: "За час" },
  { value: "180", label: "За 3 часа" },
  { value: "1440", label: "За день" },
];

export function plural(n: number, one: string, few: string, many: string) {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

/**
 * Новые комментарии задачи для человека — чужие и после его последнего
 * захода. Только тому, кто в задаче: руководителю и участнику проекта, чужой
 * задачи не открывавшим, иначе «новой» показалась бы вся переписка.
 */
export function freshComments(t: Pick<TaskRow, "my_roles" | "comments_new">): number {
  const mine = t.my_roles.some(
    (r) =>
      r === "creator" || r === "head" || r === "assignee" || r === "coassignee" || r === "watcher",
  );
  return mine ? (t.comments_new ?? 0) : 0;
}

// ---- Кто что может -------------------------------------------------------------

export type StatusAction =
  | "start"
  | "complete"
  | "accept"
  | "return"
  | "defer"
  | "cancel"
  | "reopen";

export type TaskPerms = {
  boss: boolean;
  assignee: boolean;
  worker: boolean;
  /** Название, описание, срочность, проверка, участники. */
  edit: boolean;
  /** Срок: free — свободно, reason — с причиной, null — нельзя. */
  deadline: "free" | "reason" | null;
  /** Чек-листы и файлы. */
  work: boolean;
  delegate: boolean;
  member: boolean;
  actions: { action: StatusAction; label: string; primary?: boolean; danger?: boolean }[];
};

export function taskPerms(
  t: Pick<TaskRow, "my_roles" | "status" | "requires_review"> & {
    deadline?: string | null;
    deadline_rule?: string;
  },
): TaskPerms {
  const r = new Set(t.my_roles);
  const boss = r.has("creator") || r.has("head") || r.has("manager");
  const assignee = r.has("assignee");
  const worker = boss || assignee || r.has("coassignee");
  const open = t.status === "new" || t.status === "in_progress" || t.status === "deferred";
  const closed = t.status === "done" || t.status === "cancelled";
  const actions: TaskPerms["actions"] = [];
  if (worker && (t.status === "new" || t.status === "deferred"))
    actions.push({ action: "start", label: "Начать" });
  if ((boss || assignee) && open)
    actions.push({
      action: "complete",
      label: t.requires_review && !boss ? "На проверку" : "Завершить",
      primary: true,
    });
  if (boss && t.status === "review")
    actions.push({ action: "accept", label: "Принять", primary: true });
  if (boss && (t.status === "review" || t.status === "done"))
    actions.push({
      action: "return",
      label: t.status === "review" ? "Вернуть" : "Вернуть в работу",
    });
  if (worker && (t.status === "new" || t.status === "in_progress"))
    actions.push({ action: "defer", label: "Отложить" });
  // У завершённой постановщику хватает «Вернуть в работу» (то же, но с комментарием).
  if ((boss || assignee) && closed && !(boss && t.status === "done"))
    actions.push({ action: "reopen", label: "Возобновить" });
  if (boss && !closed) actions.push({ action: "cancel", label: "Отменить задачу", danger: true });
  const rule = t.deadline_rule ?? "reason";
  return {
    boss,
    assignee,
    worker,
    edit: boss,
    deadline: boss
      ? "free"
      : assignee && rule !== "forbid"
        ? // Первый срок — без причины (решение владельца 2026-12-24), как в базе.
          rule === "free" || t.deadline === null
          ? "free"
          : "reason"
        : null,
    work: worker,
    delegate: boss || assignee,
    member:
      r.has("creator") ||
      r.has("head") ||
      r.has("assignee") ||
      r.has("coassignee") ||
      r.has("watcher"),
    actions,
  };
}

type StatusStep = { action: StatusAction; status: TaskStatus };

/** Куда ведёт действие (зеркало `task_set_status`). */
function statusAfter(a: StatusAction, requiresReview: boolean, boss: boolean): TaskStatus {
  switch (a) {
    case "start":
    case "return":
    case "reopen":
      return "in_progress";
    case "complete":
      return requiresReview && !boss ? "review" : "done";
    case "accept":
      return "done";
    case "defer":
      return "deferred";
    case "cancel":
      return "cancelled";
  }
}

/**
 * Поле «Статус» карточки (решение владельца 2026-12-25): `next` — стрелка
 * «в следующий статус» (новая и отложенная → в работе → на проверке или
 * завершена → завершена), `done` — галочка «готово» из любого открытого
 * статуса. null — такого шага у человека сейчас нет.
 */
export function statusSteps(
  t: Pick<TaskRow, "my_roles" | "status" | "requires_review">,
  perms: Pick<TaskPerms, "actions" | "boss"> = taskPerms(t),
): { next: StatusStep | null; done: StatusStep | null } {
  const step = (...wanted: StatusAction[]): StatusStep | null => {
    const action = wanted.find((w) => perms.actions.some((a) => a.action === w));
    return action ? { action, status: statusAfter(action, t.requires_review, perms.boss) } : null;
  };
  const fresh = t.status === "new" || t.status === "deferred";
  return {
    next: fresh ? step("start") : step("complete", "accept"),
    done: step("complete", "accept"),
  };
}

/** Поля свойств карточки, которые могут быть пустыми, — в порядке показа. */
export type TaskField =
  | "head"
  | "coassignees"
  | "watchers"
  | "deadline"
  | "project"
  | "tags"
  | "repeat";

/** Можно ли включить повтор обычной задаче: постановщик, открытая, не подзадача. */
export function canStartRepeat(
  t: Pick<TaskFull, "my_roles" | "status" | "parent_id" | "recurrence_id">,
): boolean {
  return (
    !t.recurrence_id &&
    !t.parent_id &&
    t.status !== "done" &&
    t.status !== "cancelled" &&
    t.my_roles.includes("creator")
  );
}

/**
 * Пустые поля свойств карточки (решение владельца 2026-12-25): их сворачивает
 * «Показать меньше». Поля, которого у человека нет вовсе (пустой руководитель
 * не постановщику, повтор тому, кто не может его включить), здесь нет —
 * иначе «Показать больше» ничего бы не открыла.
 */
export function emptyTaskFields(
  t: Pick<
    TaskFull,
    | "members"
    | "my_roles"
    | "deadline"
    | "project_id"
    | "tags"
    | "status"
    | "parent_id"
    | "recurrence_id"
  >,
  boss: boolean,
): TaskField[] {
  const empty: Record<TaskField, boolean> = {
    head: boss && !headOf(t),
    coassignees: memberIds(t, "coassignee").length === 0,
    watchers: memberIds(t, "watcher").length === 0,
    deadline: !t.deadline,
    project: !t.project_id,
    tags: t.tags.length === 0,
    repeat: canStartRepeat(t),
  };
  return (Object.keys(empty) as TaskField[]).filter((k) => empty[k]);
}

/**
 * Хлебные крошки карточки (решение владельца 2026-12-25): проект → все
 * родительские задачи → эта. Проект — самой верхней задачи цепочки, где он
 * есть. Задача без проекта и без родительской — пусто: выше идти некуда.
 */
export function taskCrumbs(t: Pick<TaskFull, "project" | "ancestors">): {
  project: ProjectBrief | null;
  ancestors: TaskAncestor[];
} {
  const ancestors = t.ancestors ?? [];
  for (const a of ancestors) if ("id" in a && a.project) return { project: a.project, ancestors };
  return { project: t.project, ancestors };
}

/**
 * Статус задачи выпадающим списком (решение владельца 2026-12-18): все
 * переходы, доступные человеку. Пункты — статусы, в которые
 * человек может перевести задачу сейчас, и действие базы для каждого
 * (`task_set_status`); первый — текущий статус без действия.
 */
export function statusOptions(
  t: Pick<TaskRow, "my_roles" | "status" | "requires_review">,
  perms: Pick<TaskPerms, "actions" | "boss"> = taskPerms(t),
): { status: TaskStatus; action: StatusAction | null }[] {
  const out: { status: TaskStatus; action: StatusAction | null }[] = [
    { status: t.status, action: null },
  ];
  for (const { action } of perms.actions) {
    const status = statusAfter(action, t.requires_review, perms.boss);
    if (!out.some((o) => o.status === status)) out.push({ status, action });
  }
  const order: TaskStatus[] = ["new", "in_progress", "deferred", "review", "done", "cancelled"];
  return out.sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status));
}

const isClosed = (s: TaskStatus) => s === "done" || s === "cancelled";

/**
 * Время в ленте комментариев и событий (как в таск-трекере владельца):
 * «только что», «5 минут назад», «2 часа назад» (до 6 часов), дальше —
 * дата и время в поясе человека.
 */
export function relTime(iso: string, tz: string, now = Date.now()): string {
  const diff = Math.max(0, now - Date.parse(iso));
  const min = Math.floor(diff / 60000);
  if (min < 1) return "только что";
  if (min < 60) return `${min} ${plural(min, "минуту", "минуты", "минут")} назад`;
  const h = Math.floor(min / 60);
  if (h < 6) return `${h} ${plural(h, "час", "часа", "часов")} назад`;
  return formatMoment(iso, tz);
}

export function isOverdue(t: Pick<TaskRow, "deadline" | "status">, now = new Date()): boolean {
  // «На проверке» — не просрочена: исполнитель сдал, ждут постановщика (как в базе).
  return !!t.deadline && !isClosed(t.status) && t.status !== "review" && new Date(t.deadline) < now;
}

export function memberIds(t: Pick<TaskRow, "members">, role: TaskRow["members"][number]["role"]) {
  return t.members.filter((m) => m.role === role).map((m) => m.user_id);
}

export const assigneeOf = (t: Pick<TaskRow, "members">) => memberIds(t, "assignee")[0] ?? null;
export const creatorOf = (t: Pick<TaskRow, "members">) => memberIds(t, "creator")[0] ?? null;
/** «Руководитель задачи» — его может не быть. */
export const headOf = (t: Pick<TaskRow, "members">) => memberIds(t, "head")[0] ?? null;

/** «86 задач: 60 готово, 20 в работе, 6 просрочено». */
export function batchText(b: NonNullable<TaskRow["batch"]>): string {
  const open = b.total - b.done - b.cancelled;
  const parts = [`${b.done} готово`, `${open} в работе`];
  if (b.overdue > 0) parts.push(`${b.overdue} просрочено`);
  return `${b.total} ${plural(b.total, "задача", "задачи", "задач")}: ${parts.join(", ")}`;
}

// ---- Время в поясе человека ------------------------------------------------------

const formatters = new Map<string, Intl.DateTimeFormat>();
function partsIn(date: Date, tz: string) {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    formatters.set(tz, f);
  }
  const p = Object.fromEntries(f.formatToParts(date).map((x) => [x.type, x.value]));
  return {
    day: `${p.year}-${p.month}-${p.day}`,
    hour: Number(p.hour) % 24,
    minute: Number(p.minute),
  };
}

/** Дата «2026-11-14» в поясе. */
export const localDay = (date: Date, tz: string) => partsIn(date, tz).day;

/** Время «18:00» в поясе. */
export function localTime(date: Date, tz: string): string {
  const p = partsIn(date, tz);
  return `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
}

function offsetMinutes(date: Date, tz: string): number {
  const p = partsIn(date, tz);
  const [y, m, d] = p.day.split("-").map(Number);
  const asUtc = Date.UTC(y, m - 1, d, p.hour, p.minute);
  const floored = Math.floor(date.getTime() / 60_000) * 60_000;
  return Math.round((asUtc - floored) / 60_000);
}

/** Момент времени «день + время» в поясе. */
export function zoned(day: string, time: string, tz: string): Date {
  const [y, m, d] = day.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  const off1 = offsetMinutes(new Date(guess), tz);
  let ts = guess - off1 * 60_000;
  const off2 = offsetMinutes(new Date(ts), tz);
  if (off2 !== off1) ts = guess - off2 * 60_000;
  return new Date(ts);
}

export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

/** 1 — понедельник … 7 — воскресенье. */
export function isoDow(day: string): number {
  const [y, m, d] = day.split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return dow === 0 ? 7 : dow;
}

export type WorkCalendar = ReadonlyMap<string, DayKind>;
const isWorking = (day: string, cal: WorkCalendar) => dayKind(day, cal) !== "off";

export function nextWorkingDay(day: string, cal: WorkCalendar): string {
  let d = day;
  for (let i = 0; i < 40 && !isWorking(d, cal); i++) d = addDays(d, 1);
  return d;
}

/** Последний рабочий день недели дня (пн–вс), не раньше from; нет — null. */
function lastWorkingOfWeek(day: string, from: string, cal: WorkCalendar): string | null {
  for (let d = addDays(day, 7 - isoDow(day)); d >= from; d = addDays(d, -1)) {
    if (isWorking(d, cal)) return d;
  }
  return null;
}

/** «18:00:00» из базы → «18:00». */
export const hhmm = (t: string | null | undefined) => (t ?? "18:00").slice(0, 5);

const WEEKDAY = ["вс", "пн", "вт", "ср", "чт", "пт", "сб"];
function shortDay(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${WEEKDAY[dow]} ${String(d).padStart(2, "0")}.${String(m).padStart(2, "0")}`;
}

export type QuickDeadline = { key: string; label: string; hint: string; date: Date };

/**
 * Быстрые сроки (план, 4.4) — по рабочим дням и концу рабочего дня
 * человека: «Сегодня» (прошёл конец дня — до 23:59), следующий рабочий
 * день, конец недели, через неделю (5 рабочих дней).
 */
export function quickDeadlines(
  now: Date,
  tz: string,
  workdayEnd: string,
  cal: WorkCalendar,
): QuickDeadline[] {
  const end = hhmm(workdayEnd);
  const today = localDay(now, tz);
  const todayEnd = zoned(today, end, tz) > now ? zoned(today, end, tz) : zoned(today, "23:59", tz);
  const next = nextWorkingDay(addDays(today, 1), cal);
  // Конец рабочего дня пятницы уже прошёл — «конец недели» это следующая неделя,
  // а не срок в прошлом.
  const thisWeek = lastWorkingOfWeek(today, today, cal);
  const weekEnd =
    (thisWeek && zoned(thisWeek, end, tz) > now ? thisWeek : null) ??
    lastWorkingOfWeek(addDays(today, 7), addDays(today, 1), cal) ??
    next;
  let plus5 = today;
  for (let i = 0; i < 5; i++) plus5 = nextWorkingDay(addDays(plus5, 1), cal);
  const at = (day: string) => zoned(day, end, tz);
  return [
    { key: "today", label: "Сегодня", hint: `до ${localTime(todayEnd, tz)}`, date: todayEnd },
    {
      key: "next",
      label: next === addDays(today, 1) ? "Завтра" : shortDay(next),
      hint: `${shortDay(next)}, ${end}`,
      date: at(next),
    },
    { key: "week", label: "Конец недели", hint: `${shortDay(weekEnd)}, ${end}`, date: at(weekEnd) },
    { key: "plus5", label: "Через неделю", hint: `${shortDay(plus5)}, ${end}`, date: at(plus5) },
  ];
}

/** «сегодня, 18:00», «завтра, 10:00», «пт 14.11, 18:00», «14.11.2027, 18:00». */
export function formatDeadline(iso: string, tz: string, now = new Date()): string {
  const d = new Date(iso);
  const day = localDay(d, tz);
  const today = localDay(now, tz);
  const time = localTime(d, tz);
  if (day === today) return `сегодня, ${time}`;
  if (day === addDays(today, 1)) return `завтра, ${time}`;
  if (day === addDays(today, -1)) return `вчера, ${time}`;
  const [y, m, dd] = day.split("-");
  if (y === today.slice(0, 4)) return `${shortDay(day)}, ${time}`;
  return `${dd}.${m}.${y}, ${time}`;
}

/** Дата и время по-русски для истории: «14.11.2026, 18:00». */
export function formatMoment(iso: string | null | undefined, tz: string): string {
  if (!iso) return "без срока";
  const d = new Date(iso);
  const [y, m, dd] = localDay(d, tz).split("-");
  return `${dd}.${m}.${y}, ${localTime(d, tz)}`;
}

// ---- Группы по сроку (список задач, «по сроку») ------------------------------------

export type ColumnKey = "overdue" | "today" | "tomorrow" | "week" | "next" | "later" | "none";

/** Группы списка по сроку: «Без срока» — первой (решение владельца 2026-12-18). */
const COLUMNS: { key: ColumnKey; title: string }[] = [
  { key: "none", title: "Без срока" },
  { key: "overdue", title: "Просрочены" },
  { key: "today", title: "Сегодня" },
  { key: "tomorrow", title: "Завтра" },
  { key: "week", title: "Эта неделя" },
  { key: "next", title: "Следующая неделя" },
  { key: "later", title: "Позже" },
];

export function deadlineColumn(deadline: string | null, now: Date, tz: string): ColumnKey {
  if (!deadline) return "none";
  const d = new Date(deadline);
  if (d < now) return "overdue";
  const day = localDay(d, tz);
  const today = localDay(now, tz);
  if (day === today) return "today";
  if (day === addDays(today, 1)) return "tomorrow";
  const sunday = addDays(today, 7 - isoDow(today));
  if (day <= sunday) return "week";
  if (day <= addDays(sunday, 7)) return "next";
  return "later";
}

// ---- История ------------------------------------------------------------------------

export function eventText(e: TaskEvent, name: (id: string) => string, tz: string): string {
  const d = e.data ?? {};
  const s = (k: string) => (typeof d[k] === "string" ? (d[k] as string) : "");
  switch (e.kind) {
    case "created":
      return d.batch_id ? "поставил(а) задачу (отдельно каждому)" : "поставил(а) задачу";
    case "title":
      return `переименовал(а): «${s("from")}» → «${s("to")}»`;
    case "description":
      return "изменил(а) описание";
    case "urgent":
      return d.to ? "отметил(а) срочной" : "снял(а) срочность";
    case "requires_review":
      return d.to ? "включил(а) «Требует проверки»" : "выключил(а) «Требует проверки»";
    case "deadline":
      return `срок: ${formatMoment(s("from") || null, tz)} → ${formatMoment(s("to") || null, tz)}`;
    case "status": {
      const from = STATUS_LABEL[s("from") as TaskStatus] ?? s("from");
      const to = STATUS_LABEL[s("to") as TaskStatus] ?? s("to");
      return `статус: ${from} → ${to}`;
    }
    case "delegated":
      return `передал(а) задачу: ${s("from") ? name(s("from")) : "—"} → ${name(s("to"))}`;
    case "creator":
      return `постановщик: ${s("from") ? name(s("from")) : "—"} → ${name(s("to"))}`;
    case "members": {
      const list = (k: string) =>
        ((d[k] as { user_id: string; role: TaskRole }[] | undefined) ?? []).map(
          (m) => `${name(m.user_id)} (${ROLE_LABEL[m.role]?.toLowerCase() ?? m.role})`,
        );
      const added = list("added");
      const removed = list("removed");
      return [
        added.length ? `добавил(а): ${added.join(", ")}` : "",
        removed.length ? `убрал(а): ${removed.join(", ")}` : "",
      ]
        .filter(Boolean)
        .join("; ");
    }
    case "project": {
      const title = (k: string) => (d[k] as { title?: string } | null)?.title ?? "без проекта";
      return `проект: ${title("from")} → ${title("to")}`;
    }
    case "stage":
      return `стадия: ${s("from") || "—"} → ${s("to")}`;
    case "check":
      return `${d.done ? "отметил(а)" : "снял(а) отметку"}: «${s("text")}»`;
    case "files": {
      const added = (d.added as string[] | undefined) ?? [];
      const removed = (d.removed as string[] | undefined) ?? [];
      if (added.length)
        return `добавил(а) ${plural(added.length, "файл", "файла", "файлов")}: ${added.join(", ")}`;
      return `убрал(а) файл: ${removed.join(", ")}`;
    }
    case "subtask":
      return `добавил(а) подзадачу «${s("title")}»`;
    case "subtask_status":
      return `подзадача «${s("title")}» — ${s("to") === "cancelled" ? "отменена" : "завершена"}`;
    case "parent":
      return d.to ? "сделал(а) подзадачей другой задачи" : "отвязал(а) от родительской задачи";
    case "result":
      return d.cleared ? "убрал(а) результат" : "написал(а) результат";
    case "tags": {
      const added = (d.added as string[] | undefined) ?? [];
      const removed = (d.removed as string[] | undefined) ?? [];
      return [
        added.length ? `добавил(а) теги: ${added.map((x) => `#${x}`).join(", ")}` : "",
        removed.length ? `убрал(а) теги: ${removed.map((x) => `#${x}`).join(", ")}` : "",
      ]
        .filter(Boolean)
        .join("; ");
    }
    case "result_required":
      return d.to ? "включил(а) «Нужен результат»" : "выключил(а) «Нужен результат»";
    default:
      return e.kind;
  }
}

/** Название задачи из сообщения чата: первая непустая строка, до 300 знаков. */
export function titleFromMessage(text: string): string {
  const t = (text.split("\n").find((l) => l.trim()) ?? "").trim();
  return t.length > 300 ? `${t.slice(0, 299).trimEnd()}…` : t;
}

// ---- «Мой план» -------------------------------------------------------------------------

type PlanItem = { column_id: string | null; sort_order: number; task: { id: string } };

/** Карточки колонки сверху вниз (null — «Входящие»). */
export function planColumnCards<T extends PlanItem>(cards: T[], column: string | null): T[] {
  return cards
    .map((c, i) => ({ c, i }))
    .filter((x) => x.c.column_id === column)
    .sort((a, b) => a.c.sort_order - b.c.sort_order || a.i - b.i)
    .map((x) => x.c);
}

/**
 * Порядок колонки после переноса карточки `taskId` в `column` перед
 * `beforeId` (null — в конец): id карточек колонки сверху вниз.
 */
export function planMoveOrder(
  cards: PlanItem[],
  taskId: string,
  column: string | null,
  beforeId: string | null,
): string[] {
  const current = planColumnCards(cards, column).map((c) => c.task.id);
  if (beforeId === taskId && current.includes(taskId)) return current;
  const ids = current.filter((id) => id !== taskId);
  const at = beforeId ? ids.indexOf(beforeId) : -1;
  if (at < 0) ids.push(taskId);
  else ids.splice(at, 0, taskId);
  return ids;
}

// ---- Группировка списка и дорожки досок ---------------------------------------------------

export type TaskGroup<T> = {
  key: string;
  title: string;
  /** Группа проекта — его цвет; исполнителя — он сам (аватарка). */
  color?: string | null;
  userId?: string | null;
  rows: T[];
};

type Groupable = Pick<TaskRow, "project" | "members" | "status" | "deadline">;

/**
 * Задачи группами, порядок строк внутри сохраняется. Проекты и люди — по
 * алфавиту, «без проекта» / «без исполнителя» — в конце; статусы — как в
 * фильтре; сроки — как колонки «Сроков», завершённые — отдельной группой.
 */
export function groupTasks<T extends Groupable>(
  rows: T[],
  by: TaskGroupBy,
  ctx: { now: Date; tz: string; name: (id: string) => string },
): TaskGroup<T>[] {
  const groups = new Map<string, TaskGroup<T>>();
  const put = (key: string, make: () => Omit<TaskGroup<T>, "rows" | "key">, row: T) => {
    let g = groups.get(key);
    if (!g) {
      g = { key, ...make(), rows: [] };
      groups.set(key, g);
    }
    g.rows.push(row);
  };
  for (const t of rows) {
    if (by === "project") {
      put(
        t.project?.id ?? "",
        () => ({ title: t.project?.title ?? "Без проекта", color: t.project?.color ?? null }),
        t,
      );
    } else if (by === "assignee") {
      const id = assigneeOf(t);
      put(id ?? "", () => ({ title: id ? ctx.name(id) : "Без исполнителя", userId: id }), t);
    } else if (by === "status") {
      put(t.status, () => ({ title: STATUS_LABEL[t.status] }), t);
    } else if (isClosed(t.status)) {
      put("closed", () => ({ title: "Завершены" }), t);
    } else {
      const col = deadlineColumn(t.deadline, ctx.now, ctx.tz);
      put(col, () => ({ title: COLUMNS.find((c) => c.key === col)!.title }), t);
    }
  }
  const list = [...groups.values()];
  const fixed: string[] | null =
    by === "status"
      ? STATUS_ORDER
      : by === "deadline"
        ? [...COLUMNS.map((c) => c.key), "closed"]
        : null;
  return list.sort((a, b) =>
    fixed
      ? fixed.indexOf(a.key) - fixed.indexOf(b.key)
      : a.key === "" || b.key === ""
        ? (a.key === "" ? 1 : 0) - (b.key === "" ? 1 : 0)
        : a.title.localeCompare(b.title, "ru"),
  );
}

// ---- Фильтры: адрес ↔ RPC -------------------------------------------------------------

/** Параметры task_list. */
export function filtersToParams(f: TaskFilters, offset = 0, limit = 100): Record<string, unknown> {
  return {
    role: f.role ?? "all",
    statuses: f.status ?? [],
    show_done: !!f.done,
    deadline: f.deadline ?? null,
    deadline_from: f.deadline === "range" ? (f.dfrom ?? null) : null,
    deadline_to: f.deadline === "range" ? (f.dto ?? null) : null,
    creator: f.creator ?? null,
    assignee: f.assignee ?? null,
    created_from: f.cfrom ?? null,
    created_to: f.cto ?? null,
    q: f.q ?? "",
    checklist_mine: !!f.mine,
    scope: f.team ? "team" : f.all ? "all" : null,
    project: f.project ?? null,
    sort: f.sort ?? "deadline",
    dir: f.dir ?? "asc",
    tag: f.tag ?? null,
    done_days: f.doneDays ?? null,
    completed_from: f.zfrom ?? null,
    completed_to: f.zto ?? null,
    limit,
    offset,
  };
}

/**
 * По какому столбцу отсортирован список: без выбора — по сроку; «Срочные» и
 * «Новые — первыми» — не столбцы, стрелки в шапке нет.
 */
export function taskColumnSort(f: Pick<TaskFilters, "sort" | "dir">): TableSort {
  const key = f.sort ?? "deadline";
  if (!SORT_OPTIONS.find((o) => o.key === key)?.column) return null;
  return { key, dir: f.dir ?? "asc" };
}

/**
 * Нажали на заголовок столбца: по возрастанию → по убыванию → порядок по
 * умолчанию (по сроку) — как во всех таблицах портала (`nextSort`).
 */
export function toggleTaskSort(
  f: Pick<TaskFilters, "sort" | "dir">,
  key: string,
): Pick<TaskFilters, "sort" | "dir"> {
  const next = nextSort(taskColumnSort(f), key);
  return {
    sort: next && next.key !== "deadline" ? (next.key as TaskSort) : undefined,
    dir: next?.dir === "desc" ? "desc" : undefined,
  };
}

const VIEW_KEYS = new Set(["role", "sort", "dir", "group"]);

/** Есть ли фильтры, кроме вкладки роли, порядка и группировки. */
export function hasExtraFilters(f: TaskFilters): boolean {
  return Object.entries(f).some(([k, v]) => !VIEW_KEYS.has(k) && v !== undefined && v !== false);
}

/**
 * Подходит ли задача под фильтры — для досок, где все задачи уже в браузере
 * («Мой план»): проект, тег, срочность, постановщик, исполнитель,
 * соисполнитель, срок — так же, как
 * считает `task_list` в базе (день и неделя — в поясе человека, неделя — до
 * конца воскресенья; «Просрочены» — только открытые, `isOverdue`).
 */
export function matchTaskFilters(
  t: Pick<TaskRow, "deadline" | "status" | "urgent" | "project_id" | "tags" | "members">,
  f: TaskFilters,
  now: Date,
  tz: string,
): boolean {
  if (f.project && t.project_id !== f.project) return false;
  if (f.tag && !t.tags.some((g) => g.id === f.tag)) return false;
  if (f.urgent && !t.urgent) return false;
  if (f.coassignee && !memberIds(t, "coassignee").includes(f.coassignee)) return false;
  if (f.creator && !memberIds(t, "creator").includes(f.creator)) return false;
  if (f.assignee && !memberIds(t, "assignee").includes(f.assignee)) return false;
  if (!f.deadline) return true;
  if (f.deadline === "none") return !t.deadline;
  if (f.deadline === "overdue") return isOverdue(t, now);
  if (!t.deadline) return false;
  const day = localDay(new Date(t.deadline), tz);
  if (f.deadline === "range") return (!f.dfrom || day >= f.dfrom) && (!f.dto || day <= f.dto);
  const today = localDay(now, tz);
  if (day < today) return false;
  if (f.deadline === "today") return day === today;
  return day <= addDays(today, 7 - isoDow(today));
}

/** Фильтры без пустых значений — для адреса и сохранения. */
/**
 * Что из фильтров задач запоминается между заходами (lib/remembered-filters.ts):
 * без набранного поиска и дат периода («Срок: период» — тоже, без дат он
 * пуст), группировка и вид — да.
 */
export function rememberedTaskFilters(f: TaskFilters): TaskFilters {
  const { q: _q, dfrom: _df, dto: _dt, cfrom: _cf, cto: _ct, zfrom: _zf, zto: _zt, ...rest } = f;
  if (rest.deadline === "range") delete rest.deadline;
  return rest;
}

export function cleanFilters(f: TaskFilters): TaskFilters {
  return Object.fromEntries(
    Object.entries(f).filter(
      ([, v]) => v !== undefined && v !== false && v !== "" && !(Array.isArray(v) && !v.length),
    ),
  ) as TaskFilters;
}

// ---- Чек-листы формы -----------------------------------------------------------------

/** Чек-лист в форме постановки и регулярной задачи. */
export type DraftList = { title: string; items: { text: string; assignee_id?: string | null }[] };

/** Только заполненное — для записи. */
export function cleanLists(lists: DraftList[]): DraftList[] {
  return lists
    .map((l) => ({
      title: l.title.trim() || "Чек-лист",
      items: l.items.filter((i) => i.text.trim()).map((i) => ({ ...i, text: i.text.trim() })),
    }))
    .filter((l) => l.items.length > 0);
}

/**
 * Копия задачи (меню карточки на досках): название с «(копия)», описание,
 * люди, срок, проект, срочность, проверка и результат, чек-листы без отметок,
 * теги. Файлы и комментарии не копируются. Постановщик копии — тот, кто
 * копирует.
 */
export function taskCopyDraft(t: TaskFull, me: string): NewTask {
  const of = (role: string) => t.members.filter((m) => m.role === role).map((m) => m.user_id);
  const assignee = of("assignee")[0] ?? me;
  const suffix = " (копия)";
  return {
    title: t.title.slice(0, 300 - suffix.length) + suffix,
    description: t.description?.length ? t.description : null,
    deadline: t.deadline,
    urgent: t.urgent,
    requires_review: t.requires_review,
    result_required: t.result_required,
    assignees: [assignee],
    head: of("head")[0] ?? null,
    coassignees: of("coassignee").filter((x) => x !== assignee),
    watchers: of("watcher").filter((x) => x !== assignee),
    checklists: t.checklists.map((c) => ({
      title: c.title,
      items: c.items.map((i) => ({ text: i.text, assignee_id: i.assignee_id })),
    })),
    project_id: t.project_id,
    tags: t.tags.map((g) => g.id),
  };
}
