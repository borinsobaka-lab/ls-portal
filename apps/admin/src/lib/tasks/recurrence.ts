/**
 * Регулярная задача на настоящих датах: когда появится ближайшая и до какого
 * числа её выполнить — пример под расписанием (решение владельца 2026-12-23:
 * «срок через N рабочих дней» без дат непонятен). Считает так же, как база:
 * `task_rec_next`, `task_recurrence_first_run`, `work_add_days`. Тест —
 * recurrence.test.ts.
 */
import {
  addDays,
  hhmm,
  isoDow,
  localDay,
  nextWorkingDay,
  ruleMonthdays,
  zoned,
  type WorkCalendar,
} from "./logic";
import type { SortGetters } from "@/lib/table-sort";
import { STATUS_ORDER } from "./search";
import type { Recurrence, RecurrenceRule, RecurrenceTask } from "./types";

/** Первый подходящий день после `after`; «после выполнения» — дня нет. */
function nextRuleDay(rule: RecurrenceRule, after: string, cal: WorkCalendar): string | null {
  if (rule.freq === "after_close") return null;
  let day = after;
  for (let i = 0; i < 400; i++) {
    day = addDays(day, 1);
    if (rule.freq === "daily") return day;
    if (rule.freq === "workdays" && nextWorkingDay(day, cal) === day) return day;
    if (rule.freq === "weekly" && rule.weekdays.includes(isoDow(day))) return day;
    if (rule.freq === "monthly") {
      const [y, m, d] = day.split("-").map(Number);
      const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
      if (ruleMonthdays(rule).some((x) => Math.min(x, last) === d)) return day;
    }
  }
  return null;
}

export type RecurrenceExample = {
  posted: Date;
  deadline: Date | null;
  /** Срок не позже появления — задача сразу просрочена. */
  late: boolean;
};

export function recurrenceExample(
  rule: RecurrenceRule,
  time: string,
  t: Pick<RecurrenceTask, "deadline_days" | "deadline_time">,
  env: { now: Date; tz: string; workdayEnd: string; cal: WorkCalendar },
  /** Первая задача уже поставлена — следующая не раньше завтра. */
  firstPosted = false,
): RecurrenceExample | null {
  const { now, tz, workdayEnd, cal } = env;
  if (!time) return null;
  const today = localDay(now, tz);
  let day = nextRuleDay(rule, firstPosted ? today : addDays(today, -1), cal);
  if (day === today && zoned(day, time, tz) <= now) day = nextRuleDay(rule, today, cal);
  if (!day) return null;
  const posted = zoned(day, time, tz);
  if (t.deadline_days == null) return { posted, deadline: null, late: false };
  let due = nextWorkingDay(day, cal);
  for (let i = 0; i < t.deadline_days; i++) due = nextWorkingDay(addDays(due, 1), cal);
  const deadline = zoned(due, hhmm(t.deadline_time || workdayEnd), tz);
  return { posted, deadline, late: deadline <= posted };
}

/** «понедельник, 28 декабря, 09:00». */
export function longMoment(d: Date, tz: string): string {
  const day = d.toLocaleDateString("ru-RU", {
    timeZone: tz,
    weekday: "long",
    day: "numeric",
    month: "long",
  });
  const time = d.toLocaleTimeString("ru-RU", {
    timeZone: tz,
    hour: "2-digit",
    minute: "2-digit",
  });
  return `${day}, ${time}`;
}

// ---- Таблица «Регулярных»: фильтры и сортировка -----------------------------------

/** Кому ставятся задачи: исполнитель не выбран — самому владельцу. */
export function recurrenceAssignees(r: Pick<Recurrence, "task" | "owner_id">): string[] {
  return r.task.assignees?.length ? r.task.assignees : [r.owner_id];
}

const FREQ_ORDER: RecurrenceRule["freq"][] = [
  "daily",
  "workdays",
  "weekly",
  "monthly",
  "after_close",
];

/**
 * Место в порядке «чаще — выше»: каждый день, будни, по дням недели, по числам,
 * после выполнения; внутри — по первому дню (понедельник, 1-е число) и времени.
 */
export function recurrenceRank(rule: RecurrenceRule, time: string): number {
  const day =
    rule.freq === "weekly"
      ? Math.min(...rule.weekdays)
      : rule.freq === "monthly"
        ? ruleMonthdays(rule)[0]
        : rule.freq === "after_close"
          ? rule.after_days
          : 0;
  const [h, m] = hhmm(time).split(":").map(Number);
  return FREQ_ORDER.indexOf(rule.freq) * 1e8 + day * 1e4 + h * 60 + m;
}

export type RecurrenceFilters = {
  whose: "all" | "mine" | "others";
  freq: RecurrenceRule["freq"] | "all";
  state: "all" | "on" | "off";
  /** id проекта, `none` — без проекта. */
  project: string;
  /** id человека; пусто — любой. */
  assignee: string;
  creator: string;
};

/** Подходит ли регулярная под фильтры и поиск по названию. */
export function matchRecurrence(r: Recurrence, f: RecurrenceFilters, query: string): boolean {
  if (f.whose !== "all" && r.mine !== (f.whose === "mine")) return false;
  if (f.freq !== "all" && r.rule.freq !== f.freq) return false;
  if (f.state !== "all" && r.active !== (f.state === "on")) return false;
  if (f.project !== "all" && (r.project?.id ?? "none") !== f.project) return false;
  if (f.assignee && !recurrenceAssignees(r).includes(f.assignee)) return false;
  if (f.creator && r.owner_id !== f.creator) return false;
  const q = query.trim().toLowerCase().replace(/ё/g, "е");
  return !q || r.title.toLowerCase().replace(/ё/g, "е").includes(q);
}

/** Значения столбцов таблицы для сортировки (`sortRows`); пустые — в конце. */
export function recurrenceSort(name: (id: string) => string): SortGetters<Recurrence> {
  return {
    title: (r) => r.title,
    rule: (r) => recurrenceRank(r.rule, r.at_time),
    assignee: (r) => name(recurrenceAssignees(r)[0]),
    creator: (r) => name(r.owner_id),
    next: (r) => (r.active && r.next_run_at ? new Date(r.next_run_at) : null),
    last: (r) => (r.last_task ? STATUS_ORDER.indexOf(r.last_task.status) : null),
    // Первое нажатие — включённые сверху.
    active: (r) => !r.active,
  };
}
