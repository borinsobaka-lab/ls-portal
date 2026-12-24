/**
 * «Упрощённый вид» постановки по шаблону (решение владельца 2026-12-24):
 * поля по одному шагу, как анкета. Какие шаги, что на них спрашивать и что
 * показать в конце. Вид — components/tasks/template-guide.tsx. Тест —
 * template-steps.test.ts.
 */
import { documentLines } from "@/lib/kb/document";

import { plural } from "./logic";
import { TEMPLATE_FIELDS, templateFilled } from "./templates";
import type { RecurrenceTask, TaskTemplate, TemplateField } from "./types";

export type GuideStep = "title" | TemplateField | "review";

/** Не обязательные, но нужные почти всегда: спрашиваем, если в шаблоне пусто. */
const BASIC: TemplateField[] = ["assignee", "deadline"];

/**
 * Шаги по порядку: название, обязательные поля, исполнитель и срок (если
 * шаблон их не задал), описание — и проверка. Заполненное шаблоном
 * необязательное не спрашиваем: оно видно на последнем шаге.
 */
export function templateSteps(t: Pick<TaskTemplate, "task" | "required">): GuideStep[] {
  const filled = templateFilled(t.task);
  const asked = TEMPLATE_FIELDS.map((f) => f.key).filter(
    (k) => t.required.includes(k) || k === "description" || (BASIC.includes(k) && !filled.has(k)),
  );
  return ["title", ...asked, "review"];
}

/** Вопрос шага и пояснение под ним. */
export const STEP_TEXT: Record<GuideStep, { title: string; hint: string }> = {
  title: {
    title: "Как назвать задачу?",
    hint: "Коротко: что нужно сделать. Название из шаблона можно оставить.",
  },
  assignee: {
    title: "Кто выполнит задачу?",
    hint: "Можно выбрать нескольких. Если никого не выбрать, задача останется за вами.",
  },
  head: {
    title: "Кто руководит задачей?",
    hint: "Этот человек получает все уведомления о задаче и вместе с вами принимает работу.",
  },
  coassignees: {
    title: "Кто поможет исполнителю?",
    hint: "Соисполнители работают над задачей вместе с ним.",
  },
  watchers: {
    title: "Кто следит за задачей?",
    hint: "Наблюдатели видят задачу и получают уведомления.",
  },
  deadline: { title: "К какому сроку выполнить?", hint: "Выберите день и время." },
  project: { title: "В какой проект поставить?", hint: "Задачу проекта видят все его участники." },
  tags: { title: "Какие теги добавить?", hint: "По тегам задачу легче найти." },
  description: {
    title: "Что важно знать исполнителю?",
    hint: "Подробности, ссылки, что считать готовым.",
  },
  checklists: {
    title: "Из каких пунктов состоит работа?",
    hint: "Исполнитель отметит каждый готовый пункт.",
  },
  files: {
    title: "Какие файлы приложить?",
    hint: "Документы, фото, таблицы — всё, что нужно для работы.",
  },
  review: {
    title: "Проверьте задачу",
    hint: "Нажмите на строку, чтобы поправить ответ. Если всё верно — ставьте задачу.",
  },
};

export type SummaryInput = {
  assignees: string[];
  head: string | null;
  coassignees: string[];
  watchers: string[];
  /** Срок словами; пусто — без срока. */
  deadline: string;
  project: string;
  tags: string[];
  description: unknown[] | null;
  checklists: RecurrenceTask["checklists"];
  files: string[];
};

/** Заполненное — словами, для последнего шага. Пустых полей в ответе нет. */
export function summaryValues(
  v: SummaryInput,
  name: (id: string) => string,
): Partial<Record<TemplateField, string>> {
  const people = (ids: string[]) => ids.map(name).join(", ");
  const items = (v.checklists ?? []).reduce(
    (n, l) => n + l.items.filter((i) => i.text.trim()).length,
    0,
  );
  const text = documentLines(v.description)
    .map((l) => l.text)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  const all: Record<TemplateField, string> = {
    assignee: people(v.assignees),
    head: v.head ? name(v.head) : "",
    coassignees: people(v.coassignees),
    watchers: people(v.watchers),
    deadline: v.deadline,
    project: v.project,
    tags: v.tags.join(", "),
    description: v.description?.length ? text || "Картинки или файлы" : "",
    checklists: items ? `${items} ${plural(items, "пункт", "пункта", "пунктов")}` : "",
    files: v.files.join(", "),
  };
  return Object.fromEntries(Object.entries(all).filter(([, x]) => x));
}
