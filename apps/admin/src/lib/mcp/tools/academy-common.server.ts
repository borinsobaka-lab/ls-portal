import { z } from "zod/v4";

import { dbErrorText, type DbError } from "../errors";
import { ToolError, zId, type ToolContext } from "../tool";

/**
 * «Академия» — общее для файлов инструментов раздела: чтение и запись таблиц
 * `acad_*` клиентом сотрудника (как конструктор курсов портала: команда
 * читает их под RLS, пишут — с правом «Создаёт курсы»), подписи, схемы.
 */

export type CourseRow = {
  id: string;
  folder_id: string | null;
  title: string;
  description: string;
  status: "draft" | "published" | "archived";
  sequential: boolean;
  pass_percent: number;
  default_due_days: number | null;
  created_at: string;
  updated_at: string;
  published_at: string | null;
};
export type StepRow = {
  id: string;
  course_id: string;
  kind: "lesson" | "quiz";
  title: string;
  sort_order: number | null;
  source_node_id: string | null;
  source_published_at: string | null;
  pass_percent: number | null;
  content_updated_at: string | null;
  questions_updated_at: string | null;
  created_at: string;
};
export type OptionRow = { id: string; text: string; correct: boolean };
export type QuestionRow = {
  id: string;
  step_id: string;
  sort_order: number | null;
  kind: "single" | "multiple" | "open";
  text: string;
  options: OptionRow[];
  points: number;
  allow_file: boolean;
  explanation: string;
  review_notes: string;
};

export const COURSE_COLUMNS =
  "id, folder_id, title, description, status, sequential, pass_percent, default_due_days, created_at, updated_at, published_at";
export const STEP_COLUMNS =
  "id, course_id, kind, title, sort_order, source_node_id, source_published_at, pass_percent, content_updated_at, questions_updated_at, created_at";
export const QUESTION_COLUMNS =
  "id, step_id, sort_order, kind, text, options, points, allow_file, explanation, review_notes";

export const COURSE_STATUS_HELP =
  "Статусы курса: draft — черновик (ученики не видят), published — опубликован (виден тем, кому назначен), archived — в архиве (скрыт, история сохранена).";
export const PROGRESS_HELP =
  "Ход ученика: not_started — не начат, in_progress — проходит, review — ответы на проверке, completed — пройден; overdue — срок вышел, а курс не пройден.";
export const ATTEMPT_HELP =
  "Попытка теста: passed — сдан, failed — не сдан, review — свободные ответы ждут проверяющего.";
export const TEAM_ONLY =
  "Только тем, кто ведёт обучение (права «Академии»: создаёт курсы, проверяет ответы, администратор) — остальным база откажет.";
export const CREATOR_ONLY =
  "Нужно право «Академия: создаёт курсы» (или администратор «Академии») — остальным база откажет.";
export const LIVE_EDIT_NOTE =
  "У опубликованного курса черновика правок нет: изменение сразу видят ученики.";
const NO_WRITE =
  "Нет прав на это действие: курсы, уроки, тесты и назначения ведут сотрудники с правом «Академия: создаёт курсы» [forbidden]";

export const QUESTION_KIND_LABEL: Record<string, string> = {
  single: "один верный вариант",
  multiple: "несколько верных вариантов",
  open: "свободный ответ (проверяет человек)",
};

type DbResult<T> = PromiseLike<{ data: T | null; error: DbError | null }>;

/** Чтение таблицы под RLS сотрудника; ошибка базы — текстом для агента. */
export async function read<T>(query: DbResult<T>): Promise<T | null> {
  const { data, error } = await query;
  if (error) throw new ToolError(dbErrorText(error));
  return data;
}

/** Запись в таблицу под RLS: отказ политики — понятным текстом. */
export async function write<T>(query: DbResult<T>): Promise<T | null> {
  const { data, error } = await query;
  if (error) {
    if (error.code === "42501" || /row-level security/i.test(error.message ?? "")) {
      throw new ToolError(NO_WRITE);
    }
    throw new ToolError(dbErrorText(error));
  }
  return data;
}

/**
 * Правка или удаление строк: RLS молча не трогает строки, на которые нет
 * прав, — ноль затронутых значит «не найдено или нельзя».
 */
export async function writeRows<T>(query: DbResult<T[]>, what: string): Promise<T[]> {
  const rows = (await write(query)) ?? [];
  if (rows.length === 0) {
    throw new ToolError(
      `${what}: не найдено или нет прав на изменение (нужно право «Академия: создаёт курсы») [acad_not_found]`,
    );
  }
  return rows;
}

export async function loadCourse(ctx: ToolContext, courseId: string): Promise<CourseRow> {
  const course = await read<CourseRow>(
    ctx.db.from("acad_courses").select(COURSE_COLUMNS).eq("id", courseId).maybeSingle(),
  );
  if (!course) {
    throw new ToolError(
      "Курс не найден или нет доступа: каталог курсов открыт тем, кто ведёт обучение [acad_not_found]",
    );
  }
  return course;
}

export async function loadStep(
  ctx: ToolContext,
  stepId: string,
): Promise<StepRow & { content: unknown }> {
  const step = await read<StepRow & { content: unknown }>(
    ctx.db.from("acad_steps").select(`${STEP_COLUMNS}, content`).eq("id", stepId).maybeSingle(),
  );
  if (!step) {
    throw new ToolError(
      "Шаг курса не найден или нет доступа: шаги открыты тем, кто ведёт обучение [acad_not_found]",
    );
  }
  return step;
}

export async function loadSteps(ctx: ToolContext, courseId: string): Promise<StepRow[]> {
  return (
    (await read<StepRow[]>(
      ctx.db
        .from("acad_steps")
        .select(STEP_COLUMNS)
        .eq("course_id", courseId)
        .order("sort_order")
        .order("created_at"),
    )) ?? []
  );
}

export async function loadQuestions(
  ctx: ToolContext,
  filter: { courseId: string } | { stepId: string },
): Promise<QuestionRow[]> {
  const query = ctx.db.from("acad_questions").select(QUESTION_COLUMNS);
  return (
    (await read<QuestionRow[]>(
      ("courseId" in filter
        ? query.eq("course_id", filter.courseId)
        : query.eq("step_id", filter.stepId)
      )
        .order("sort_order")
        .order("created_at"),
    )) ?? []
  );
}

export const person = (id: string | null | undefined, names: Record<string, string>) =>
  id ? { id, name: names[id] ?? "Сотрудник" } : undefined;

/** Ссылки портала на курс и его части. */
export const courseUrl = {
  learner: (ctx: ToolContext, courseId: string, stepId?: string) =>
    ctx.link(`/academy/my/${courseId}${stepId ? `?step=${stepId}` : ""}`),
  builder: (ctx: ToolContext, courseId: string, stepId?: string) =>
    ctx.link(`/academy/courses/${courseId}${stepId ? `?step=${stepId}` : ""}`),
  attempt: (ctx: ToolContext, attemptId: string) => ctx.link(`/academy/attempts/${attemptId}`),
  review: (ctx: ToolContext, attemptId: string) => ctx.link(`/academy/review/${attemptId}`),
};

// ---------------------------------------------------------------- вопросы

export const zQuestion = z.object({
  kind: z
    .enum(["single", "multiple", "open"])
    .describe(
      "single — один верный вариант; multiple — несколько верных (засчитывается, если отмечены все и ничего лишнего); open — свободный ответ, его проверяет человек",
    ),
  text: z.string().min(1).max(2000).describe("Текст вопроса"),
  options: z
    .array(
      z.object({
        id: z
          .string()
          .regex(/^[A-Za-z0-9_-]{1,40}$/)
          .optional()
          .describe(
            "id варианта из academy_course_full — при правке вопроса, чтобы вариант остался тем же; у нового варианта не указывать",
          ),
        text: z.string().min(1).max(500).describe("Текст варианта"),
        correct: z.boolean().default(false).describe("Вариант верный"),
      }),
    )
    .max(20)
    .optional()
    .describe(
      "Варианты ответа для single и multiple: от 2 до 20; у single верный ровно один, у multiple — хотя бы один. У open не указывать",
    ),
  points: z.number().int().min(1).max(100).default(1).describe("Баллы за верный ответ"),
  explanation: z
    .string()
    .max(2000)
    .optional()
    .describe("Пояснение — ученик видит его после неверного ответа"),
  allow_file: z.boolean().optional().describe("Только open: ученик может приложить файл к ответу"),
  review_notes: z
    .string()
    .max(2000)
    .optional()
    .describe("Только open: эталон ответа и критерии — видит только проверяющий"),
});
export type QuestionInput = z.infer<typeof zQuestion>;

/** Строка `acad_questions` из параметров; ошибка — как проверит база, но с номером вопроса. */
export function questionRow(
  q: QuestionInput,
  where: string,
  previous?: OptionRow[],
): Omit<QuestionRow, "id" | "step_id" | "sort_order"> {
  const text = q.text.trim();
  if (!text) throw new ToolError(`${where}: напишите текст вопроса`);
  if (q.kind === "open") {
    if (q.options?.length) throw new ToolError(`${where}: у свободного ответа вариантов нет`);
    return {
      kind: "open",
      text,
      options: [],
      points: q.points,
      allow_file: !!q.allow_file,
      explanation: (q.explanation ?? "").trim(),
      review_notes: (q.review_notes ?? "").trim(),
    };
  }
  const used = new Set<string>();
  const byText = new Map((previous ?? []).map((o) => [o.text.trim(), o.id]));
  const options = (q.options ?? []).map((o) => {
    const optionText = o.text.trim();
    // Прежний id — по явному id или по тому же тексту; иначе новый.
    let id = o.id ?? byText.get(optionText) ?? "";
    if (!id || used.has(id)) id = crypto.randomUUID().slice(0, 8);
    used.add(id);
    return { id, text: optionText, correct: o.correct };
  });
  if (options.some((o) => !o.text)) throw new ToolError(`${where}: заполните все варианты`);
  if (options.length < 2) throw new ToolError(`${where}: нужно хотя бы два варианта ответа`);
  const correct = options.filter((o) => o.correct).length;
  if (q.kind === "single" && correct !== 1) {
    throw new ToolError(`${where}: у вопроса с одним ответом верный вариант — ровно один`);
  }
  if (q.kind === "multiple" && correct < 1) {
    throw new ToolError(`${where}: отметьте хотя бы один верный вариант`);
  }
  return {
    kind: q.kind,
    text,
    options,
    points: q.points,
    allow_file: false,
    explanation: (q.explanation ?? "").trim(),
    review_notes: "",
  };
}

/** Вопрос для команды: с отметками верных, пояснением и критериями. */
export function questionView(q: QuestionRow) {
  return {
    id: q.id,
    kind: q.kind,
    text: q.text,
    points: q.points,
    options: q.kind === "open" ? undefined : q.options,
    allow_file: q.allow_file || undefined,
    explanation: q.explanation,
    review_notes: q.review_notes,
  };
}

export const zCourseId = zId("id курса — из academy_courses (команде) или academy_my_courses");
export const zStepId = zId(
  "id шага курса (урока или теста) — из academy_course_full или academy_course",
);

// ---------------------------------------------------------------- текст урока частями

/** Окно чтения текста урока (знаков Markdown) — по умолчанию и предел. */
export const LESSON_WINDOW = 40_000;
export const LESSON_WINDOW_MAX = 50_000;

export const zLessonOffset = z
  .number()
  .int()
  .min(0)
  .default(0)
  .describe("С какого знака текста читать — next_offset из прошлого ответа");
export const zLessonMaxChars = z
  .number()
  .int()
  .min(1000)
  .max(LESSON_WINDOW_MAX)
  .default(LESSON_WINDOW)
  .describe("Сколько знаков текста вернуть за вызов");

export const LESSON_PARTS_HELP =
  "Длинный текст приходит частями: next_offset в ответе — передайте его в offset, чтобы получить продолжение.";

/** Часть текста: рвётся по границе блока (пустая строка), чтобы не резать абзац и таблицу. */
export function lessonPage(md: string, offset: number, maxChars: number) {
  const total = md.length;
  const start = Math.min(offset, total);
  let end = Math.min(start + maxChars, total);
  if (end < total) {
    const cut = md.lastIndexOf("\n\n", end);
    if (cut > start + maxChars / 2) end = cut;
  }
  let next = end;
  while (next < total && md[next] === "\n") next += 1;
  const more = next < total;
  return {
    // Признаки продолжения — перед текстом: длинный ответ клиент может обрезать с конца.
    total_chars: total,
    part: start > 0 || more ? `знаки ${start}–${end} из ${total}` : undefined,
    next_offset: more ? next : undefined,
    text: md.slice(start, end).trim(),
  };
}

export type LessonEdit = { find: string; replace: string };

/**
 * Точечная правка Markdown урока: каждый фрагмент должен встречаться ровно
 * один раз; ошибка — ничего не меняется.
 */
export function applyLessonEdits(md: string, edits: LessonEdit[], append?: string): string {
  let out = md;
  edits.forEach((edit, i) => {
    const count = out.split(edit.find).length - 1;
    const label = `Правка ${i + 1}: фрагмент «${edit.find.slice(0, 60)}${edit.find.length > 60 ? "…" : ""}»`;
    if (count === 0) {
      throw new ToolError(
        `${label} не найден в тексте. Возьмите точный текст из academy_lesson (с символами разметки). Ничего не сохранено`,
      );
    }
    if (count > 1) {
      throw new ToolError(
        `${label} встречается ${count} раза — добавьте соседние слова, чтобы он был один. Ничего не сохранено`,
      );
    }
    out = out.replace(edit.find, () => edit.replace);
  });
  if (append?.trim()) out = out.trim() ? `${out}\n\n${append.trim()}` : append.trim();
  return out;
}

/**
 * Можно ли заменить текст урока целиком присланным: длинный урок агент читает
 * частями, и замена текстом одной части обрезала бы хвост. Возвращает причину
 * отказа или null.
 */
export function fullTextProblem(
  currentLength: number,
  newLength: number,
  fullText: boolean,
): string | null {
  if (currentLength <= LESSON_WINDOW) return null;
  if (!fullText) {
    return `Урок длинный (${currentLength} знаков — больше одной части чтения), а text заменяет его целиком: без остальных частей хвост урока пропадёт. Для правки фрагмента используйте academy_lesson_edit; чтобы заменить весь текст, прочитайте все части (academy_lesson, offset) и передайте полный текст с full_text: true. Ничего не сохранено`;
  }
  if (newLength < currentLength * 0.8) {
    return `Присланный текст (${newLength} знаков) заметно короче текущего (${currentLength}) — похоже, это не весь урок. Проверьте, что собраны все части (academy_lesson, offset до конца). Сократить урок можно через academy_lesson_edit (replace: "" удаляет фрагмент). Ничего не сохранено`;
  }
  return null;
}
