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
import type { RecurrenceRule, RecurrenceTask } from "./types";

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
