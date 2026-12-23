/**
 * Шаблоны задач (решение владельца 2026-12-23) и общее с регулярными:
 * подпись «кому и к какому сроку», срок «через N рабочих дней» → момент,
 * задача → шаблон. Хранится `RecurrenceTask` (без файлов и дат). Схема —
 * db/migrations/2026-12-24_task_chat_owner_fixes.sql. Тест — templates.test.ts.
 */
import { withoutDescriptionFiles } from "@/lib/rich-text/pending-images";

import { addDays, hhmm, localDay, nextWorkingDay, plural, zoned, type WorkCalendar } from "./logic";
import type { RecurrenceTask, TaskFull, TaskTemplate } from "./types";

/** «Исполнитель: Игорь · соисполнители: Ирина · срок — через 2 рабочих дня». */
export function whoText(
  t: RecurrenceTask,
  name: (id: string) => string,
  /** Как назвать пустого исполнителя: у своей регулярной это вы. */
  nobody = "Исполнитель — вы",
): string {
  const list = (ids: string[]) =>
    ids.length <= 3
      ? ids.map(name).join(", ")
      : `${ids.slice(0, 2).map(name).join(", ")} и ещё ${ids.length - 2}`;
  const a = t.assignees ?? [];
  const co = t.coassignees ?? [];
  const parts: string[] = [];
  if (a.length === 0) parts.push(nobody);
  else if (a.length === 1) parts.push(`Исполнитель: ${name(a[0])}`);
  else if (t.mode === "separate") parts.push(`Отдельная каждому (${a.length}): ${list(a)}`);
  else parts.push(`Общая задача: ${list(a)}`);
  if (co.length) parts.push(`соисполнители: ${list(co)}`);
  const d = t.deadline_days;
  parts.push(d == null ? "без срока" : `срок — ${offsetText(d)}`);
  return parts.join(" · ");
}

/** Срок задачи из шаблона: N рабочих дней от сегодня, к времени или концу дня. */
export function templateDeadline(
  t: Pick<RecurrenceTask, "deadline_days" | "deadline_time">,
  now: Date,
  tz: string,
  workdayEnd: string,
  cal: WorkCalendar,
): string | null {
  if (t.deadline_days == null) return null;
  let day = localDay(now, tz);
  for (let i = 0; i < t.deadline_days; i++) day = nextWorkingDay(addDays(day, 1), cal);
  return zoned(day, hhmm(t.deadline_time || workdayEnd), tz).toISOString();
}

/**
 * Обратно: срок задачи → «через N рабочих дней» и время — для следующих задач
 * повтора. Выходной срок — ближайший рабочий день после него.
 */
export function deadlineOffset(
  deadline: string | null,
  now: Date,
  tz: string,
  cal: WorkCalendar,
): Pick<RecurrenceTask, "deadline_days" | "deadline_time"> {
  if (!deadline) return { deadline_days: null, deadline_time: null };
  const due = new Date(deadline);
  const last = localDay(due, tz);
  let day = localDay(now, tz);
  let n = 0;
  while (day < last && n < 365) {
    day = nextWorkingDay(addDays(day, 1), cal);
    n++;
  }
  return {
    deadline_days: n,
    deadline_time: due.toLocaleTimeString("ru-RU", {
      timeZone: tz,
      hour: "2-digit",
      minute: "2-digit",
    }),
  };
}

/** «через 2 рабочих дня» — срок следующих задач. */
export function offsetText(days: number): string {
  return days === 0
    ? "в день постановки"
    : `через ${days} ${plural(days, "рабочий день", "рабочих дня", "рабочих дней")}`;
}

/**
 * Шаблон из поставленной задачи: люди, проект, теги, чек-листы, описание,
 * настройки. Срока нет (в шаблоне он «через N дней» — задают в нём самом),
 * файлов и картинок описания тоже: они лежат в папке этой задачи и видны
 * только её участникам.
 */
export function templateFromTask(t: TaskFull): RecurrenceTask {
  const of = (role: string) => t.members.filter((m) => m.role === role).map((m) => m.user_id);
  return {
    title: t.title,
    description: t.description?.length ? withoutDescriptionFiles(t.description) : null,
    project_id: t.project_id,
    assignees: of("assignee"),
    mode: "separate",
    coassignees: of("coassignee"),
    watchers: of("watcher"),
    checklists: t.checklists.map((c) => ({
      title: c.title,
      items: c.items.map((i) => ({ text: i.text, assignee_id: i.assignee_id })),
    })),
    urgent: t.urgent,
    requires_review: t.requires_review,
    result_required: t.result_required,
    tags: t.tags.map((g) => g.id),
    deadline_days: null,
    deadline_time: null,
  };
}

/** Чей шаблон — подписью в списке. */
export function templateScopeText(t: Pick<TaskTemplate, "scope" | "project">): string {
  if (t.scope === "shared") return "Общий";
  return t.scope === "project" ? `Проект «${t.project?.title ?? ""}»` : "Личный";
}

/** Поиск по названию шаблона и задачи: все слова запроса. */
export function matchTemplate(t: TaskTemplate, query: string): boolean {
  const hay = `${t.name} ${t.task.title}`.toLowerCase().replace(/ё/g, "е");
  return query
    .toLowerCase()
    .replace(/ё/g, "е")
    .split(/\s+/)
    .every((w) => hay.includes(w));
}
