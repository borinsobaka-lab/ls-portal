/**
 * Шаблоны задач (решение владельца 2026-12-23) и общее с регулярными:
 * подпись «кому и к какому сроку», срок «через N рабочих дней» → момент,
 * задача → шаблон, обязательные поля и что видно в форме по шаблону (решение
 * владельца 2026-12-24). Хранится `RecurrenceTask` (без дат). Схема —
 * db/migrations/2026-12-24_zzzzzzzzzzzzz_task_templates_audience.sql. Тест —
 * templates.test.ts.
 */
import { withoutDescriptionFiles } from "@/lib/rich-text/pending-images";

import { addDays, hhmm, localDay, nextWorkingDay, plural, zoned, type WorkCalendar } from "./logic";
import type { RecurrenceTask, TaskFull, TaskTemplate, TemplateField } from "./types";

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
  const lead = t.head ? `руководитель: ${name(t.head)}` : "";
  if (a.length === 0) parts.push(nobody);
  else if (a.length === 1) parts.push(`Исполнитель: ${name(a[0])}`);
  else if (t.mode === "separate") parts.push(`Отдельная каждому (${a.length}): ${list(a)}`);
  else parts.push(`Общая задача: ${list(a)}`);
  if (lead) parts.push(lead);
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
 * файлы (те же, без копий), настройки. Срока нет (в шаблоне он «через N
 * дней» — задают в нём самом), картинок описания тоже: они лежат в папке этой
 * задачи и видны только её участникам.
 */
export function templateFromTask(t: TaskFull): RecurrenceTask {
  const of = (role: string) => t.members.filter((m) => m.role === role).map((m) => m.user_id);
  return {
    title: t.title,
    description: t.description?.length ? withoutDescriptionFiles(t.description) : null,
    project_id: t.project_id,
    assignees: of("assignee"),
    head: of("head")[0] ?? null,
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

/** Файлы задачи — в шаблон (до 20): читать их смогут все, кому он открыт. */
export function templateFiles(t: Pick<TaskFull, "files">): RecurrenceTask["files"] {
  return t.files.slice(0, 20).map((f) => ({
    path: f.path,
    name: f.name,
    mime: f.mime,
    size: f.size,
    ...(f.width && f.height ? { width: f.width, height: f.height } : {}),
    ...(f.thumb ? { thumb: f.thumb } : {}),
  }));
}

// ---- Обязательные поля и «Показать больше» -------------------------------------------

/** Поля в порядке формы; `prop` — строка первого блока, прочие — разделы ниже. */
export const TEMPLATE_FIELDS: { key: TemplateField; label: string; prop: boolean }[] = [
  { key: "assignee", label: "Исполнитель", prop: true },
  { key: "head", label: "Руководитель задачи", prop: true },
  { key: "coassignees", label: "Соисполнители", prop: true },
  { key: "watchers", label: "Наблюдатели", prop: true },
  { key: "deadline", label: "Срок", prop: true },
  { key: "project", label: "Проект", prop: true },
  { key: "tags", label: "Теги", prop: true },
  { key: "description", label: "Описание", prop: false },
  { key: "checklists", label: "Чек-лист", prop: false },
  { key: "files", label: "Файлы", prop: false },
];

export const fieldLabel = (key: string) => TEMPLATE_FIELDS.find((f) => f.key === key)?.label ?? key;

/** Чем заполнено поле задачи: по этому и «заполнено», и «обязательное пустое». */
export type FieldValues = {
  assignees?: string[];
  head?: string | null;
  coassignees?: string[];
  watchers?: string[];
  /** Срок задачи или «через N дней» шаблона. */
  deadline?: string | number | null;
  project_id?: string | null;
  tags?: string[];
  /** Есть ли текст или картинка в описании. */
  description?: boolean;
  checklists?: RecurrenceTask["checklists"];
  files?: number;
};

/** Какие поля заполнены — так же, как считает база (task_template_missing). */
export function filledFields(v: FieldValues): Set<TemplateField> {
  const on: [TemplateField, boolean][] = [
    ["assignee", !!v.assignees?.length],
    ["head", !!v.head],
    ["coassignees", !!v.coassignees?.length],
    ["watchers", !!v.watchers?.length],
    ["deadline", v.deadline !== null && v.deadline !== undefined && v.deadline !== ""],
    ["project", !!v.project_id],
    ["tags", !!v.tags?.length],
    ["description", !!v.description],
    ["checklists", !!v.checklists?.some((l) => l.items.some((i) => i.text.trim()))],
    ["files", !!v.files],
  ];
  return new Set(on.filter(([, x]) => x).map(([k]) => k));
}

/** Заполненное в самом шаблоне. */
export function templateFilled(t: RecurrenceTask): Set<TemplateField> {
  return filledFields({
    ...t,
    deadline: t.deadline_days,
    description: !!t.description?.length,
    files: t.files?.length,
  });
}

/** Обязательные, но пустые — в порядке формы. */
export function missingFields(
  required: readonly TemplateField[],
  filled: ReadonlySet<TemplateField>,
): TemplateField[] {
  return TEMPLATE_FIELDS.map((f) => f.key).filter((k) => required.includes(k) && !filled.has(k));
}

/**
 * Строки первого блока, видные сразу при постановке по шаблону: заполненные
 * в шаблоне, обязательные и те, где уже что-то стоит (проект страницы).
 * Прочие — за «Показать больше». Поле шаблона, которое очистили, остаётся.
 */
export function visibleFields(
  t: Pick<TaskTemplate, "task" | "required">,
  filled: ReadonlySet<TemplateField>,
): Set<TemplateField> {
  return new Set([...templateFilled(t.task), ...t.required, ...filled]);
}

// ---- Список шаблонов ----------------------------------------------------------------

/** Чей шаблон — подписью в списке. */
export function templateScopeText(t: Pick<TaskTemplate, "scope" | "project">): string {
  if (t.scope === "shared") return "Для всех";
  if (t.scope === "custom") return "Для выбранных";
  return t.scope === "project" ? `Проект «${t.project?.title ?? ""}»` : "Личный";
}

/** Описание шаблона одной строкой, без разметки Markdown. */
export const plainText = (md: string) =>
  md
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`#>~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();

/** Поиск по названию и описанию шаблона и названию задачи: все слова запроса. */
export function matchTemplate(t: TaskTemplate, query: string): boolean {
  const hay = `${t.name} ${t.task.title} ${t.description ?? ""}`.toLowerCase().replace(/ё/g, "е");
  return query
    .toLowerCase()
    .replace(/ё/g, "е")
    .split(/\s+/)
    .every((w) => hay.includes(w));
}

export type TemplateFilters = {
  scope: "all" | TaskTemplate["scope"];
  /** Проект задачи; «» — любой. */
  project: string;
  tag: string;
  /** Отдел или роль, которым открыт (`unit:…`, `role:…`). */
  target: string;
  /** Кто завёл. */
  author: string;
  /** Люди, заданные в шаблоне, по роли в задаче. */
  assignee: string;
  head: string;
  coassignee: string;
  watcher: string;
  /** Что в шаблоне есть (`TEMPLATE_HAS`). */
  has: string;
};

/** Люди шаблона по ролям — для карточки и фильтров. */
export function templatePeople(
  t: RecurrenceTask,
): { key: "assignee" | "head" | "coassignee" | "watcher"; label: string; ids: string[] }[] {
  return [
    { key: "assignee", label: "Исполнитель", ids: t.assignees ?? [] },
    { key: "head", label: "Руководитель", ids: t.head ? [t.head] : [] },
    { key: "coassignee", label: "Соисполнители", ids: t.coassignees ?? [] },
    { key: "watcher", label: "Наблюдатели", ids: t.watchers ?? [] },
  ];
}

/** Фильтр «Что есть в шаблоне». */
export const TEMPLATE_HAS: { value: string; text: string; test: (t: TaskTemplate) => boolean }[] = [
  { value: "deadline", text: "Со сроком", test: (t) => templateFilled(t.task).has("deadline") },
  {
    value: "checklists",
    text: "С чек-листом",
    test: (t) => templateFilled(t.task).has("checklists"),
  },
  { value: "files", text: "С файлами", test: (t) => templateFilled(t.task).has("files") },
  { value: "required", text: "С обязательными полями", test: (t) => t.required.length > 0 },
  { value: "urgent", text: "Срочные", test: (t) => !!t.task.urgent },
  { value: "review", text: "С проверкой", test: (t) => !!t.task.requires_review },
  { value: "result", text: "С результатом", test: (t) => !!t.task.result_required },
  { value: "nobody", text: "Без исполнителя", test: (t) => !t.task.assignees?.length },
];

export const NO_TEMPLATE_FILTERS: TemplateFilters = {
  scope: "all",
  project: "",
  tag: "",
  target: "",
  author: "",
  assignee: "",
  head: "",
  coassignee: "",
  watcher: "",
  has: "",
};

export const templateProject = (t: TaskTemplate) => t.project ?? t.task_project ?? null;

export function filterTemplates(
  list: TaskTemplate[],
  f: TemplateFilters,
  query: string,
): TaskTemplate[] {
  return list.filter(
    (t) =>
      (f.scope === "all" || t.scope === f.scope) &&
      (!f.project || templateProject(t)?.id === f.project) &&
      (!f.tag || !!t.task.tags?.includes(f.tag)) &&
      (!f.target || t.targets.some((x) => `${x.type}:${x.id}` === f.target)) &&
      (!f.author || t.created_by === f.author) &&
      templatePeople(t.task).every((p) => !f[p.key] || p.ids.includes(f[p.key])) &&
      (!f.has || TEMPLATE_HAS.some((h) => h.value === f.has && h.test(t))) &&
      matchTemplate(t, query),
  );
}
