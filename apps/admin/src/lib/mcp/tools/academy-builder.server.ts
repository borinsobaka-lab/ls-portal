import { z } from "zod/v4";

import { publishIssues, quizzesToRecheck, recheckText, staleLessons } from "@/lib/academy/logic";
import { documentFilePaths } from "@/lib/kb/document";

import { blocksToMarkdown, markdownToBlocks } from "../markdown";
import { zonedIso } from "../time";
import { defineTool, ToolError, zId, zLimit, type ToolContext, type ToolDef } from "../tool";
import {
  applyLessonEdits,
  COURSE_COLUMNS,
  COURSE_STATUS_HELP,
  courseUrl,
  CREATOR_ONLY,
  fullTextProblem,
  LESSON_WINDOW,
  lessonPage,
  LIVE_EDIT_NOTE,
  loadCourse,
  loadQuestions,
  loadStep,
  loadSteps,
  QUESTION_COLUMNS,
  questionRow,
  questionView,
  read,
  STEP_COLUMNS,
  TEAM_ONLY,
  write,
  writeRows,
  zCourseId,
  zQuestion,
  zStepId,
  type CourseRow,
  type QuestionRow,
  type StepRow,
} from "./academy-common.server";

/**
 * «Академия» — каталог и конструктор курсов (команде). Каталог, шаги и
 * вопросы портал читает и пишет таблицами `acad_*` под RLS (lib/academy/data.ts,
 * components/academy/course-builder.tsx) — инструменты делают то же; порядок —
 * RPC `acad_reorder`, статьи уроков — `acad_course_sources`.
 */

type FolderRow = { id: string; title: string; sort_order: number };
type OverviewRow = {
  course_id: string;
  learners: number;
  completed: number;
  in_progress: number;
  not_started: number;
  review: number;
  overdue: number;
};
type SourceRow = {
  step_id: string;
  node_id: string;
  base_id: string;
  node_title: string;
  published_at: string | null;
  available: boolean;
};

const STATUSES = ["draft", "published", "archived"] as const;
const norm = (v: string) => v.toLowerCase().replace(/ё/g, "е");

function courseView(c: CourseRow, folder: string | null | undefined, tz: string, ctx: ToolContext) {
  return {
    course_id: c.id,
    title: c.title,
    description: c.description,
    folder: folder ?? undefined,
    folder_id: c.folder_id,
    status: c.status,
    sequential: c.sequential,
    pass_percent: c.pass_percent,
    default_due_days: c.default_due_days,
    published_at: zonedIso(c.published_at, tz),
    updated_at: zonedIso(c.updated_at, tz),
    url: courseUrl.builder(ctx, c.id),
  };
}

async function loadFolders(ctx: ToolContext): Promise<FolderRow[]> {
  return (
    (await read<FolderRow[]>(
      ctx.db
        .from("acad_folders")
        .select("id, title, sort_order")
        .order("sort_order")
        .order("created_at"),
    )) ?? []
  );
}

async function attemptsCount(ctx: ToolContext, column: "course_id" | "step_id", id: string) {
  const { count } = await ctx.db
    .from("acad_attempts")
    .select("id", { count: "exact", head: true })
    .eq(column, id);
  return count ?? 0;
}

/** Что помешает ученикам после публикации — как окно «Опубликовать курс» портала. */
async function courseIssues(ctx: ToolContext, c: CourseRow): Promise<string[]> {
  const [steps, questions] = await Promise.all([
    loadSteps(ctx, c.id),
    loadQuestions(ctx, { courseId: c.id }),
  ]);
  const counts: Record<string, number> = {};
  for (const q of questions) counts[q.step_id] = (counts[q.step_id] ?? 0) + 1;
  return publishIssues(steps, counts, c.sequential);
}

// ================================================================ каталог

const courses = defineTool({
  name: "academy_courses",
  section: "academy",
  title: "Каталог курсов",
  description: `Все курсы «Академии» с папками — раздел «Курсы» и отчёт по курсам: статус, папка, проходной процент,
    сколько учеников и как они идут (пройдено, проходят, не начали, на проверке, просрочено). ${COURSE_STATUS_HELP}
    ${TEAM_ONLY} Курс целиком — academy_course_full, ученики курса — academy_course_learners.`,
  input: {
    status: z.enum(STATUSES).optional().describe("Только курсы с этим статусом"),
    folder_id: zId("Только курсы этой папки (id из этого же инструмента)").optional(),
    query: z.string().max(200).optional().describe("Поиск по названию и описанию"),
    limit: zLimit(300, 100),
    offset: z.number().int().min(0).default(0).describe("Сколько курсов пропустить"),
  },
  async run(a, ctx) {
    // Отчёт по курсам — RPC с проверкой «команда»: не команде база откажет здесь.
    const overview = (await ctx.rpc<OverviewRow[]>("acad_overview")) ?? [];
    const [rows, folders, tz] = await Promise.all([
      read<CourseRow[]>(
        ctx.db.from("acad_courses").select(COURSE_COLUMNS).order("sort_order").order("created_at"),
      ),
      loadFolders(ctx),
      ctx.timeZone(),
    ]);
    const stats = new Map(overview.map((o) => [o.course_id, o]));
    const folderTitle = new Map(folders.map((f) => [f.id, f.title]));
    const words = norm(a.query ?? "")
      .split(/\s+/)
      .filter(Boolean);
    const all = rows ?? [];
    const found = all.filter((c) => {
      if (a.status && c.status !== a.status) return false;
      if (a.folder_id && c.folder_id !== a.folder_id) return false;
      const hay = norm(`${c.title} ${c.description}`);
      return words.every((w) => hay.includes(w));
    });
    return {
      total: found.length,
      folders: folders.map((f) => ({
        id: f.id,
        title: f.title,
        courses: all.filter((c) => c.folder_id === f.id).length,
      })),
      courses: found.slice(a.offset, a.offset + a.limit).map((c) => {
        const s = stats.get(c.id);
        return {
          ...courseView(c, c.folder_id ? folderTitle.get(c.folder_id) : null, tz, ctx),
          description: undefined,
          folder_id: undefined,
          learners: s
            ? {
                total: s.learners,
                completed: s.completed,
                in_progress: s.in_progress,
                not_started: s.not_started,
                review: s.review,
                overdue: s.overdue,
              }
            : undefined,
        };
      }),
      has_more: found.length > a.offset + a.limit || undefined,
      url: ctx.link("/academy/courses"),
    };
  },
});

const courseFull = defineTool({
  name: "academy_course_full",
  section: "academy",
  title: "Курс целиком (для команды)",
  description: `Курс для тех, кто его ведёт: настройки и шаги по порядку с id; у теста — вопросы с вариантами,
    отметками верных, пояснениями и критериями свободных ответов. include_lessons: true — ещё и тексты уроков
    (Markdown, всего до ${LESSON_WINDOW} знаков: что не поместилось, помечено text_next_offset или text_omitted —
    дочитать academy_lesson), иначе текст одного урока — academy_lesson. Отмечает, что помешает ученикам
    (publish_issues: курс без шагов, тест без вопросов), у каких тестов стоит перепроверить вопросы (recheck:
    после их правки изменились уроки) и какие уроки-копии статей базы знаний устарели (article_changed).
    ${TEAM_ONLY} Ученикам верные ответы не отдаются — им academy_course.`,
  input: {
    course_id: zCourseId,
    include_lessons: z.boolean().default(false).describe("Вернуть и тексты уроков"),
  },
  async run(a, ctx) {
    // RPC с проверкой «команда» — заодно статьи, из которых сделаны уроки.
    const sources =
      (await ctx.rpc<SourceRow[]>("acad_course_sources", { p_course: a.course_id })) ?? [];
    const [course, questions, folders, tz] = await Promise.all([
      loadCourse(ctx, a.course_id),
      loadQuestions(ctx, { courseId: a.course_id }),
      loadFolders(ctx),
      ctx.timeZone(),
    ]);
    const steps =
      (await read<(StepRow & { content?: unknown })[]>(
        (a.include_lessons
          ? ctx.db.from("acad_steps").select(`${STEP_COLUMNS}, content`)
          : ctx.db.from("acad_steps").select(STEP_COLUMNS)
        )
          .eq("course_id", a.course_id)
          .order("sort_order")
          .order("created_at"),
      )) ?? [];
    const counts: Record<string, number> = {};
    for (const q of questions) counts[q.step_id] = (counts[q.step_id] ?? 0) + 1;
    const recheck = quizzesToRecheck(steps, counts);
    const stale = staleLessons(steps, sources);
    const sourceOf = new Map(sources.map((s) => [s.step_id, s]));
    // Тексты уроков — в общий предел ответа: остальное дочитывают academy_lesson.
    let budget = LESSON_WINDOW;
    const lessonText = (s: StepRow & { content?: unknown }) => {
      if (!a.include_lessons || s.kind !== "lesson") return {};
      const md = blocksToMarkdown(s.content);
      if (!md) return {};
      if (budget < 1000) {
        return { version: s.content_updated_at, text_chars: md.length, text_omitted: true };
      }
      const page = lessonPage(md, 0, budget);
      budget -= page.text.length;
      return {
        version: s.content_updated_at,
        text_chars: page.next_offset === undefined ? undefined : md.length,
        text_next_offset: page.next_offset,
        text: page.text,
      };
    };
    return {
      ...courseView(course, folders.find((f) => f.id === course.folder_id)?.title, tz, ctx),
      publish_issues: publishIssues(steps, counts, course.sequential),
      steps: steps.map((s, i) => {
        const src = sourceOf.get(s.id);
        return {
          n: i + 1,
          step_id: s.id,
          kind: s.kind,
          title: s.title,
          pass_percent: s.kind === "quiz" ? (s.pass_percent ?? course.pass_percent) : undefined,
          own_pass_percent: s.kind === "quiz" && s.pass_percent !== null ? true : undefined,
          from_article: src
            ? {
                node_id: src.node_id,
                title: src.node_title,
                url: ctx.link(`/kb/${src.base_id}/${src.node_id}`),
              }
            : undefined,
          article_changed: stale.has(s.id) ? true : undefined,
          ...lessonText(s),
          recheck: recheck.has(s.id) ? recheckText(recheck.get(s.id)!) : undefined,
          questions:
            s.kind === "quiz"
              ? questions.filter((q) => q.step_id === s.id).map(questionView)
              : undefined,
          url: courseUrl.builder(ctx, course.id, s.id),
        };
      }),
    };
  },
});

// ================================================================ курс и папки

const courseSave = defineTool({
  name: "academy_course_save",
  section: "academy",
  title: "Создать или изменить курс",
  description: `Без course_id создаёт курс (черновик; обязательно название), с course_id меняет его настройки —
    передавайте только то, что меняется. ${COURSE_STATUS_HELP} Публикация (status: published) открывает курс всем,
    кому он назначен; с недоделками (нет шагов, тест без вопросов) курс не публикуется, пока сотрудник не
    подтвердил, — тогда publish_with_issues: true. ${LIVE_EDIT_NOTE} sequential — шаги проходят строго по порядку. pass_percent — сколько
    процентов баллов нужно, чтобы сдать тест. default_due_days — срок, который подставляется новым назначениям.
    Обложку курса ставят в портале. ${CREATOR_ONLY} Уроки и тесты — academy_lesson_save, academy_quiz_save;
    назначить ученикам — academy_assign.`,
  write: true,
  input: {
    course_id: zId("id курса из academy_courses — изменить его; без id — новый курс").optional(),
    title: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .describe("Название (обязательно для нового курса)"),
    description: z.string().max(2000).optional().describe("Описание курса — обычный текст"),
    folder_id: zId("Папка курса")
      .nullable()
      .optional()
      .describe("Папка (id из academy_courses); null — без папки"),
    status: z.enum(STATUSES).optional().describe("Статус курса"),
    sequential: z.boolean().optional().describe("Проходить шаги по порядку (по умолчанию — да)"),
    pass_percent: z
      .number()
      .int()
      .min(1)
      .max(100)
      .optional()
      .describe("Проходной процент тестов курса (по умолчанию 80)"),
    default_due_days: z
      .number()
      .int()
      .min(1)
      .max(365)
      .nullable()
      .optional()
      .describe("Срок по умолчанию для назначений — дней с назначения; null — без срока"),
    publish_with_issues: z
      .boolean()
      .optional()
      .describe("true — опубликовать, несмотря на недоделки (после подтверждения сотрудника)"),
  },
  async run(a, ctx) {
    const row: Record<string, unknown> = {};
    if (a.title !== undefined) row.title = a.title.trim();
    if (a.description !== undefined) row.description = a.description.trim();
    if (a.folder_id !== undefined) row.folder_id = a.folder_id;
    if (a.status !== undefined) row.status = a.status;
    if (a.sequential !== undefined) row.sequential = a.sequential;
    if (a.pass_percent !== undefined) row.pass_percent = a.pass_percent;
    if (a.default_due_days !== undefined) row.default_due_days = a.default_due_days;

    const folders = await loadFolders(ctx);
    if (a.folder_id && !folders.some((f) => f.id === a.folder_id)) {
      throw new ToolError("Папка с таким id не найдена — список папок в academy_courses");
    }

    let saved: CourseRow;
    let publishing = a.status === "published";
    let issues: string[] = [];
    // Недоделки считаем ДО записи: опубликованный курс ученики видят сразу.
    const refuseIssues = () => {
      if (issues.length > 0 && !a.publish_with_issues) {
        throw new ToolError(
          `Курс не опубликован — есть недоделки: ${issues.join(" ")} Исправьте их или, если сотрудник подтвердил публикацию как есть, повторите с publish_with_issues: true. Ничего не сохранено`,
        );
      }
    };
    if (a.course_id) {
      if (Object.keys(row).length === 0)
        throw new ToolError("Не передано ни одного поля для изменения");
      const before = await loadCourse(ctx, a.course_id);
      publishing = publishing && before.status !== "published";
      if (publishing) {
        issues = await courseIssues(ctx, {
          ...before,
          sequential: a.sequential ?? before.sequential,
        });
        refuseIssues();
      }
      [saved] = await writeRows<CourseRow>(
        ctx.db.from("acad_courses").update(row).eq("id", a.course_id).select(COURSE_COLUMNS),
        "Курс",
      );
    } else {
      if (!row.title) throw new ToolError("Для нового курса нужно название (title)");
      if (publishing) {
        issues = publishIssues([], {}, a.sequential ?? true);
        refuseIssues();
      }
      const created = await write<CourseRow>(
        ctx.db
          .from("acad_courses")
          .insert({ id: crypto.randomUUID(), ...row })
          .select(COURSE_COLUMNS)
          .single(),
      );
      if (!created) throw new ToolError("Курс не создан");
      saved = created;
    }
    const tz = await ctx.timeZone();
    return {
      ...courseView(saved, folders.find((f) => f.id === saved.folder_id)?.title, tz, ctx),
      created: a.course_id ? undefined : true,
      warnings: publishing && issues.length > 0 ? issues : undefined,
      note: publishing
        ? `Курс опубликован: его видят все, кому он назначен. ${LIVE_EDIT_NOTE}`
        : undefined,
    };
  },
});

const courseDelete = defineTool({
  name: "academy_course_delete",
  section: "academy",
  title: "Удалить курс",
  description: `Удаляет курс навсегда вместе с уроками, тестами, назначениями, ходом и всеми ответами учеников —
    вернуть нельзя. Чтобы скрыть курс и сохранить историю, отправьте его в архив (academy_course_save, status:
    archived). Вызывайте только по прямой просьбе сотрудника, назвав ему, сколько попыток учеников пропадёт
    (ответ academy_course_learners). ${CREATOR_ONLY}`,
  write: true,
  destructive: true,
  input: { course_id: zCourseId },
  async run(a, ctx) {
    const course = await loadCourse(ctx, a.course_id);
    const attempts = await attemptsCount(ctx, "course_id", course.id);
    await writeRows(ctx.db.from("acad_courses").delete().eq("id", course.id).select("id"), "Курс");
    return { deleted: true, title: course.title, attempts_deleted: attempts };
  },
});

const folderSave = defineTool({
  name: "academy_folder_save",
  section: "academy",
  title: "Создать или переименовать папку курсов",
  description: `Папки группируют курсы в каталоге. Без folder_id создаёт папку (в конце списка), с folder_id —
    переименовывает. Положить курс в папку — academy_course_save (folder_id). ${CREATOR_ONLY}`,
  write: true,
  input: {
    folder_id: zId("id папки из academy_courses — переименовать; без id — новая папка").optional(),
    title: z.string().min(1).max(80).describe("Название папки"),
  },
  async run(a, ctx) {
    const title = a.title.trim();
    if (!title) throw new ToolError("Название папки пустое");
    if (a.folder_id) {
      const [row] = await writeRows<FolderRow>(
        ctx.db
          .from("acad_folders")
          .update({ title })
          .eq("id", a.folder_id)
          .select("id, title, sort_order"),
        "Папка",
      );
      return { folder_id: row.id, title: row.title };
    }
    const folders = await loadFolders(ctx);
    const row = await write<FolderRow>(
      ctx.db
        .from("acad_folders")
        .insert({ title, sort_order: folders.reduce((m, f) => Math.max(m, f.sort_order), 0) + 1 })
        .select("id, title, sort_order")
        .single(),
    );
    return { folder_id: row?.id, title: row?.title, created: true };
  },
});

const folderDelete = defineTool({
  name: "academy_folder_delete",
  section: "academy",
  title: "Удалить папку курсов",
  description: `Удаляет папку каталога. Курсы из неё не удаляются — остаются «без папки». ${CREATOR_ONLY}`,
  write: true,
  destructive: true,
  input: { folder_id: zId("id папки из academy_courses") },
  async run(a, ctx) {
    const inside =
      (await read<{ id: string }[]>(
        ctx.db.from("acad_courses").select("id").eq("folder_id", a.folder_id),
      )) ?? [];
    const [row] = await writeRows<FolderRow>(
      ctx.db.from("acad_folders").delete().eq("id", a.folder_id).select("id, title, sort_order"),
      "Папка",
    );
    return { deleted: true, title: row.title, courses_left_without_folder: inside.length };
  },
});

// ================================================================ шаги

function stepResult(ctx: ToolContext, s: StepRow, extra?: Record<string, unknown>) {
  return {
    step_id: s.id,
    course_id: s.course_id,
    kind: s.kind,
    title: s.title,
    ...extra,
    url: courseUrl.builder(ctx, s.course_id, s.id),
  };
}

const zLessonVersion = z
  .string()
  .max(64)
  .refine((v) => !Number.isNaN(Date.parse(v)), { message: "нужна version из academy_lesson" })
  .optional()
  .describe(
    "Необязательно: version урока из academy_lesson или academy_course_full — отказ, если текст с тех пор изменили",
  );

const BLOCK_MARK = /\{\{block:[^\s}]+/g;

/** Сколько меток {{block:…}} (картинок, файлов, видео) пропало из текста. */
function removedBlocks(before: string, after: string): number {
  const kept = new Set(after.match(BLOCK_MARK) ?? []);
  return (before.match(BLOCK_MARK) ?? []).filter((m) => !kept.has(m)).length;
}

type LessonStep = StepRow & { content: unknown };

/** Версия, которую читал агент, устарела — отказ до записи. */
function checkLessonVersion(step: LessonStep, version: string | undefined) {
  if (!version) return;
  if (!step.content_updated_at || Date.parse(version) !== Date.parse(step.content_updated_at)) {
    throw new ToolError(
      "Текст урока изменили после того, как вы его читали. Перечитайте урок (academy_lesson) и повторите правку. Ничего не сохранено [acad_lesson_conflict]",
    );
  }
}

/**
 * Запись урока. Текст — условно: только если он не менялся с момента чтения
 * (`content_updated_at` ставит триггер при каждой смене текста) — иначе правка
 * человека в портале была бы молча затёрта.
 */
async function updateLesson(
  ctx: ToolContext,
  step: LessonStep,
  row: Record<string, unknown>,
): Promise<StepRow> {
  let query = ctx.db.from("acad_steps").update(row).eq("id", step.id);
  if ("content" in row) {
    query = step.content_updated_at
      ? query.eq("content_updated_at", step.content_updated_at)
      : query.is("content_updated_at", null);
  }
  const rows = (await write<StepRow[]>(query.select(STEP_COLUMNS))) ?? [];
  if (rows.length > 0) return rows[0];
  if ("content" in row) {
    const now = await read<{ content_updated_at: string | null }>(
      ctx.db.from("acad_steps").select("content_updated_at").eq("id", step.id).maybeSingle(),
    );
    if (now && now.content_updated_at !== step.content_updated_at) {
      throw new ToolError(
        "Урок изменили, пока шла правка. Перечитайте урок (academy_lesson) и повторите. Ничего не сохранено [acad_lesson_conflict]",
      );
    }
  }
  throw new ToolError(
    "Урок: не найден или нет прав на изменение (нужно право «Академия: создаёт курсы») [acad_not_found]",
  );
}

function lessonResult(ctx: ToolContext, saved: StepRow, before?: string, after?: string) {
  return stepResult(ctx, saved, {
    version: saved.content_updated_at,
    text_chars: after?.length,
    removed_blocks:
      before !== undefined && after !== undefined
        ? removedBlocks(before, after) || undefined
        : undefined,
  });
}

const lessonSave = defineTool({
  name: "academy_lesson_save",
  section: "academy",
  title: "Создать или изменить урок",
  description: `С course_id добавляет в конец курса урок (название и текст), со step_id меняет урок — название и /
    или текст. Текст — Markdown и заменяется ЦЕЛИКОМ: метки {{block:…}} картинок, файлов и видео оставьте на
    месте — убранная метка удаляет блок (removed_blocks в ответе); блоки, которые вы не меняли, сохраняют
    оформление. Поправить или дополнить часть урока — academy_lesson_edit. Урок длиннее одной части чтения
    (${LESSON_WINDOW} знаков) заменяется только с full_text: true — когда собраны все части academy_lesson. Новые
    картинки и файлы добавляют в портале. ${LIVE_EDIT_NOTE} После правки урока перед тестом портал напомнит
    проверить вопросы теста. Порядок шагов — academy_reorder. ${CREATOR_ONLY}`,
  write: true,
  input: {
    course_id: zId("Курс, в который добавить урок (id из academy_courses)").optional(),
    step_id: zId("Урок, который изменить (step_id из academy_course_full)").optional(),
    title: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .describe("Название урока (обязательно для нового)"),
    text: z.string().max(200_000).optional().describe("Текст урока целиком — Markdown"),
    full_text: z
      .boolean()
      .optional()
      .describe("true — text содержит ВЕСЬ текст длинного урока (все части academy_lesson)"),
    version: zLessonVersion,
  },
  async run(a, ctx) {
    if (!a.course_id === !a.step_id) {
      throw new ToolError(
        "Передайте course_id (новый урок) или step_id (изменить урок) — что-то одно",
      );
    }
    if (a.step_id) {
      const step = await loadStep(ctx, a.step_id);
      if (step.kind !== "lesson")
        throw new ToolError("Этот шаг — тест: его меняет academy_quiz_save");
      const row: Record<string, unknown> = {};
      if (a.title !== undefined) row.title = a.title.trim();
      let before: string | undefined;
      if (a.text !== undefined) {
        checkLessonVersion(step, a.version);
        before = blocksToMarkdown(step.content);
        const problem = fullTextProblem(before.length, a.text.trim().length, !!a.full_text);
        if (problem) throw new ToolError(problem);
        // Прежний документ — в слияние: неизменённые блоки сохраняют id и оформление.
        row.content = markdownToBlocks(a.text, step.content);
      }
      if (Object.keys(row).length === 0) throw new ToolError("Не передано ни название, ни текст");
      const saved = await updateLesson(ctx, step, row);
      return lessonResult(
        ctx,
        saved,
        before,
        a.text === undefined ? undefined : blocksToMarkdown(row.content),
      );
    }
    const title = a.title?.trim();
    if (!title) throw new ToolError("Для нового урока нужно название (title)");
    const course = await loadCourse(ctx, a.course_id!);
    const saved = await write<StepRow>(
      ctx.db
        .from("acad_steps")
        .insert({
          course_id: course.id,
          kind: "lesson",
          title,
          content: markdownToBlocks(a.text ?? ""),
        })
        .select(STEP_COLUMNS)
        .single(),
    );
    if (!saved) throw new ToolError("Урок не создан");
    return stepResult(ctx, saved, { created: true, version: saved.content_updated_at });
  },
});

const lessonEdit = defineTool({
  name: "academy_lesson_edit",
  section: "academy",
  title: "Точечно поправить текст урока",
  description: `Правит часть текста урока, не пересылая его целиком: заменяет фрагменты и/или дописывает в конец.
    find — точный фрагмент Markdown, как его отдаёт academy_lesson (с теми же символами разметки); он должен
    встречаться в тексте ровно один раз — иначе добавьте соседние слова. replace — на что заменить (пустая
    строка — удалить). Остальной текст, картинки и файлы не затрагиваются. ${LIVE_EDIT_NOTE} ${CREATOR_ONLY}`,
  write: true,
  input: {
    step_id: zId("Урок (step_id из academy_course_full)"),
    edits: z
      .array(
        z.object({
          find: z
            .string()
            .min(1)
            .max(20_000)
            .describe("Точный фрагмент текущего текста (Markdown)"),
          replace: z.string().max(100_000).describe("Новый текст вместо него (Markdown)"),
        }),
      )
      .max(50)
      .default([])
      .describe("Замены — применяются по порядку"),
    append: z.string().max(100_000).optional().describe("Дописать в конец урока — Markdown"),
    version: zLessonVersion,
  },
  async run(a, ctx) {
    if (a.edits.length === 0 && !a.append?.trim())
      throw new ToolError("Не передано ни одной правки: нужен edits или append");
    const step = await loadStep(ctx, a.step_id);
    if (step.kind !== "lesson")
      throw new ToolError("Этот шаг — тест: его меняют academy_quiz_save и academy_question_save");
    checkLessonVersion(step, a.version);
    const before = blocksToMarkdown(step.content);
    const md = applyLessonEdits(before, a.edits, a.append);
    const content = markdownToBlocks(md, step.content);
    const saved = await updateLesson(ctx, step, { content });
    return lessonResult(ctx, saved, before, blocksToMarkdown(content));
  },
});

const lessonFromArticle = defineTool({
  name: "academy_lesson_from_article",
  section: "academy",
  title: "Урок из статьи базы знаний",
  description: `Урок — копия опубликованного текста статьи базы знаний (ученику доступ к базе не нужен, а правки
    статьи урок не меняют). С course_id и node_id добавляет такой урок в конец курса; со step_id обновляет
    урок-копию текстом последней опубликованной версии его статьи (когда academy_course_full показывает
    article_changed) — текст урока заменяется целиком. Работает только для статей без картинок и файлов: статью с
    файлами в урок превращают в портале («Урок из статьи» — там файлы копируются в папку курса). Статья должна
    быть открыта сотруднику. id статьи — из инструментов базы знаний. ${CREATOR_ONLY}`,
  write: true,
  input: {
    course_id: zId("Курс, в который добавить урок").optional(),
    node_id: zId("Статья базы знаний (id из инструментов базы знаний) — с course_id").optional(),
    step_id: zId("Урок-копия статьи, который обновить (вместо course_id и node_id)").optional(),
  },
  async run(a, ctx) {
    if (!a.step_id === !(a.course_id && a.node_id) || (a.step_id && (a.course_id || a.node_id))) {
      throw new ToolError(
        "Передайте course_id и node_id (новый урок из статьи) либо только step_id (обновить урок-копию)",
      );
    }
    const step = a.step_id ? await loadStep(ctx, a.step_id) : null;
    if (step && !step.source_node_id) {
      throw new ToolError("Этот урок сделан не из статьи — его текст меняет academy_lesson_save");
    }
    const course = step ? null : await loadCourse(ctx, a.course_id!);
    const nodeId = step?.source_node_id ?? a.node_id!;
    // Как портал (lib/academy/article-copy.ts): опубликованный текст статьи под RLS сотрудника.
    const node = await read<{
      id: string;
      kind: string;
      title: string;
      status: string;
      content: unknown[] | null;
      published_at: string | null;
    }>(
      ctx.db
        .from("kb_nodes")
        .select("id, kind, title, status, content, published_at")
        .eq("id", nodeId)
        .maybeSingle(),
    );
    if (!node || node.kind !== "article") {
      throw new ToolError("Статья не найдена или её база знаний сотруднику не открыта");
    }
    if (node.status !== "published" || !node.published_at) {
      throw new ToolError("Статья не опубликована — урок делается из опубликованного текста");
    }
    const files = documentFilePaths(node.content ?? []);
    if (files.length > 0) {
      throw new ToolError(
        `В статье есть картинки или файлы (${files.length}): их нужно скопировать в папку курса, это делает портал — «Курсы» → курс → «Урок из статьи»${step ? " / «Обновить»" : ""}. Агент делает уроки только из статей без файлов`,
      );
    }
    if (step) {
      const [saved] = await writeRows<StepRow>(
        ctx.db
          .from("acad_steps")
          .update({ content: node.content ?? [], source_published_at: node.published_at })
          .eq("id", step.id)
          .select(STEP_COLUMNS),
        "Урок",
      );
      return stepResult(ctx, saved, {
        updated_from_article: node.title,
        note: "Текст урока заменён. Проверьте вопросы теста после него",
      });
    }
    const saved = await write<StepRow>(
      ctx.db
        .from("acad_steps")
        .insert({
          course_id: course!.id,
          kind: "lesson",
          title: node.title.trim() || "Урок",
          content: node.content ?? [],
          source_node_id: node.id,
          source_published_at: node.published_at,
        })
        .select(STEP_COLUMNS)
        .single(),
    );
    if (!saved) throw new ToolError("Урок не создан");
    return stepResult(ctx, saved, { created: true, from_article: node.title });
  },
});

async function addQuestions(
  ctx: ToolContext,
  stepId: string,
  inputs: z.infer<typeof zQuestion>[],
): Promise<QuestionRow[]> {
  if (inputs.length === 0) return [];
  const existing = await loadQuestions(ctx, { stepId });
  const base = existing.reduce((m, q) => Math.max(m, q.sort_order ?? 0), 0);
  const rows = inputs.map((q, i) => ({
    step_id: stepId,
    sort_order: base + i + 1,
    ...questionRow(q, `Вопрос ${i + 1}`),
  }));
  return (
    (await write<QuestionRow[]>(
      ctx.db.from("acad_questions").insert(rows).select(QUESTION_COLUMNS),
    )) ?? []
  );
}

const quizSave = defineTool({
  name: "academy_quiz_save",
  section: "academy",
  title: "Создать или изменить тест",
  description: `С course_id добавляет в конец курса тест, со step_id меняет тест: название, свой проходной процент
    (null — как у курса). questions — вопросы, которые будут ДОБАВЛЕНЫ в конец теста (все или ни одного);
    изменить или удалить существующий вопрос — academy_question_save / academy_question_delete. Закрытые вопросы
    (single, multiple) база проверяет сама, свободные (open) проверяет человек с правом «Проверяет ответы».
    questions_checked: true — снять напоминание «проверьте вопросы» после правки уроков. Тест без вопросов
    ученик сдать не сможет. ${LIVE_EDIT_NOTE} ${CREATOR_ONLY}`,
  write: true,
  input: {
    course_id: zId("Курс, в который добавить тест (id из academy_courses)").optional(),
    step_id: zId("Тест, который изменить (step_id из academy_course_full)").optional(),
    title: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .describe("Название теста (обязательно для нового)"),
    pass_percent: z
      .number()
      .int()
      .min(1)
      .max(100)
      .nullable()
      .optional()
      .describe("Проходной процент этого теста; null — как у курса"),
    questions: z
      .array(zQuestion)
      .max(50)
      .optional()
      .describe("Вопросы для добавления в конец теста"),
    questions_checked: z
      .boolean()
      .optional()
      .describe("true — отметить «Вопросы проверены» (только у существующего теста)"),
  },
  async run(a, ctx) {
    if (!a.course_id === !a.step_id) {
      throw new ToolError(
        "Передайте course_id (новый тест) или step_id (изменить тест) — что-то одно",
      );
    }
    // Ошибку в вопросах находим до записи теста — иначе остался бы пустой тест.
    (a.questions ?? []).forEach((q, i) => questionRow(q, `Вопрос ${i + 1}`));
    let step: StepRow;
    let created = false;
    if (a.step_id) {
      const before = await loadStep(ctx, a.step_id);
      if (before.kind !== "quiz")
        throw new ToolError("Этот шаг — урок: его меняет academy_lesson_save");
      const row: Record<string, unknown> = {};
      if (a.title !== undefined) row.title = a.title.trim();
      if (a.pass_percent !== undefined) row.pass_percent = a.pass_percent;
      if (a.questions_checked) row.questions_updated_at = new Date().toISOString();
      if (Object.keys(row).length === 0 && !a.questions?.length) {
        throw new ToolError("Не передано ни одного изменения");
      }
      step = before;
      if (Object.keys(row).length > 0) {
        [step] = await writeRows<StepRow>(
          ctx.db.from("acad_steps").update(row).eq("id", before.id).select(STEP_COLUMNS),
          "Тест",
        );
      }
    } else {
      const title = a.title?.trim();
      if (!title) throw new ToolError("Для нового теста нужно название (title)");
      const course = await loadCourse(ctx, a.course_id!);
      const saved = await write<StepRow>(
        ctx.db
          .from("acad_steps")
          .insert({
            course_id: course.id,
            kind: "quiz",
            title,
            pass_percent: a.pass_percent ?? null,
          })
          .select(STEP_COLUMNS)
          .single(),
      );
      if (!saved) throw new ToolError("Тест не создан");
      step = saved;
      created = true;
    }
    const added = await addQuestions(ctx, step.id, a.questions ?? []);
    const total = (await loadQuestions(ctx, { stepId: step.id })).length;
    return stepResult(ctx, step, {
      created: created || undefined,
      own_pass_percent: step.pass_percent,
      questions_added: added.map((q) => ({ id: q.id, text: q.text })),
      questions_total: total,
      note: total === 0 ? "В тесте нет вопросов — ученик не сможет его сдать" : undefined,
    });
  },
});

const questionSave = defineTool({
  name: "academy_question_save",
  section: "academy",
  title: "Добавить или изменить вопрос теста",
  description: `Со step_id добавляет вопрос в конец теста (нужны kind и text), с question_id меняет вопрос —
    передавайте только то, что меняется; options при правке передаются целиком (с id прежних вариантов из
    academy_course_full, чтобы они остались теми же). Вид вопроса: single — один верный вариант, multiple —
    несколько верных, open — свободный ответ (проверяет человек; review_notes — эталон и критерии, их видит
    только проверяющий; allow_file — можно приложить файл). Уже сданные попытки учеников не меняются — в них
    вопрос остаётся таким, каким был. ${LIVE_EDIT_NOTE} ${CREATOR_ONLY}`,
  write: true,
  input: {
    step_id: zId("Тест, в который добавить вопрос (step_id из academy_course_full)").optional(),
    question_id: zId("Вопрос, который изменить (id из academy_course_full)").optional(),
    kind: zQuestion.shape.kind.optional(),
    text: zQuestion.shape.text.optional(),
    options: zQuestion.shape.options,
    points: z
      .number()
      .int()
      .min(1)
      .max(100)
      .optional()
      .describe("Баллы за верный ответ (по умолчанию 1)"),
    explanation: zQuestion.shape.explanation,
    allow_file: zQuestion.shape.allow_file,
    review_notes: zQuestion.shape.review_notes,
  },
  async run(a, ctx) {
    if (!a.step_id === !a.question_id) {
      throw new ToolError(
        "Передайте step_id (новый вопрос) или question_id (изменить вопрос) — что-то одно",
      );
    }
    if (a.question_id) {
      const before = await read<QuestionRow>(
        ctx.db
          .from("acad_questions")
          .select(QUESTION_COLUMNS)
          .eq("id", a.question_id)
          .maybeSingle(),
      );
      if (!before) throw new ToolError("Вопрос не найден или нет доступа [acad_not_found]");
      const kind = a.kind ?? before.kind;
      const row = questionRow(
        {
          kind,
          text: a.text ?? before.text,
          // Сменили вид на свободный — варианты уходят; иначе прежние, если новые не переданы.
          options: kind === "open" ? undefined : (a.options ?? before.options),
          points: a.points ?? before.points,
          explanation: a.explanation ?? before.explanation,
          allow_file: a.allow_file ?? before.allow_file,
          review_notes: a.review_notes ?? before.review_notes,
        },
        "Вопрос",
        before.options,
      );
      const [saved] = await writeRows<QuestionRow>(
        ctx.db.from("acad_questions").update(row).eq("id", before.id).select(QUESTION_COLUMNS),
        "Вопрос",
      );
      return { step_id: saved.step_id, question: questionView(saved) };
    }
    if (!a.kind || !a.text) throw new ToolError("Для нового вопроса нужны kind и text");
    const step = await loadStep(ctx, a.step_id!);
    const [saved] = await addQuestions(ctx, step.id, [
      {
        kind: a.kind,
        text: a.text,
        options: a.options,
        points: a.points ?? 1,
        explanation: a.explanation,
        allow_file: a.allow_file,
        review_notes: a.review_notes,
      },
    ]);
    return {
      step_id: step.id,
      created: true,
      question: questionView(saved),
      url: courseUrl.builder(ctx, step.course_id, step.id),
    };
  },
});

const questionDelete = defineTool({
  name: "academy_question_delete",
  section: "academy",
  title: "Удалить вопрос теста",
  description: `Удаляет вопрос из теста. Ответы учеников на него остаются в их уже сданных попытках. Вернуть вопрос
    нельзя — только создать заново. ${LIVE_EDIT_NOTE} ${CREATOR_ONLY}`,
  write: true,
  destructive: true,
  input: { question_id: zId("id вопроса из academy_course_full") },
  async run(a, ctx) {
    const [row] = await writeRows<QuestionRow>(
      ctx.db.from("acad_questions").delete().eq("id", a.question_id).select(QUESTION_COLUMNS),
      "Вопрос",
    );
    return { deleted: true, step_id: row.step_id, text: row.text };
  },
});

const stepDelete = defineTool({
  name: "academy_step_delete",
  section: "academy",
  title: "Удалить урок или тест",
  description: `Удаляет шаг курса навсегда: у урока — текст и отметки «изучено», у теста — вопросы и все попытки
    учеников с ответами. Вернуть нельзя. Вызывайте только по прямой просьбе сотрудника. ${CREATOR_ONLY}`,
  write: true,
  destructive: true,
  input: { step_id: zStepId },
  async run(a, ctx) {
    const step = await loadStep(ctx, a.step_id);
    const attempts = step.kind === "quiz" ? await attemptsCount(ctx, "step_id", step.id) : 0;
    await writeRows(ctx.db.from("acad_steps").delete().eq("id", step.id).select("id"), "Шаг");
    return {
      deleted: true,
      kind: step.kind,
      title: step.title,
      course_id: step.course_id,
      attempts_deleted: step.kind === "quiz" ? attempts : undefined,
    };
  },
});

const reorder = defineTool({
  name: "academy_reorder",
  section: "academy",
  title: "Порядок шагов курса или вопросов теста",
  description: `Расставляет по порядку шаги курса (what: steps, parent_id — id курса) или вопросы теста (what:
    questions, parent_id — step_id теста). ids — ВСЕ id шагов курса (или вопросов теста) в новом порядке, без
    пропусков и лишних; текущий порядок — academy_course_full. В курсе «по порядку» новый порядок сразу меняет,
    какие шаги открыты ученикам. ${CREATOR_ONLY}`,
  write: true,
  idempotent: true,
  input: {
    what: z.enum(["steps", "questions"]).describe("Что переставляем: шаги курса или вопросы теста"),
    parent_id: zId("id курса (для steps) или step_id теста (для questions)"),
    ids: z.array(zId("id шага или вопроса")).min(1).max(500).describe("Все id в новом порядке"),
  },
  async run(a, ctx) {
    const current =
      a.what === "steps"
        ? (await loadSteps(ctx, (await loadCourse(ctx, a.parent_id)).id)).map((s) => ({
            id: s.id,
            title: s.title,
          }))
        : (await loadQuestions(ctx, { stepId: (await loadStep(ctx, a.parent_id)).id })).map(
            (q) => ({ id: q.id, title: q.text }),
          );
    const want = new Set(a.ids);
    const have = new Set(current.map((c) => c.id));
    if (want.size !== a.ids.length) throw new ToolError("В ids есть повторы");
    const missing = current.filter((c) => !want.has(c.id));
    const extra = a.ids.filter((id) => !have.has(id));
    if (missing.length > 0 || extra.length > 0) {
      throw new ToolError(
        `ids должны содержать все ${a.what === "steps" ? "шаги курса" : "вопросы теста"} и только их.` +
          (missing.length ? ` Не хватает: ${missing.map((m) => m.id).join(", ")}.` : "") +
          (extra.length ? ` Лишние: ${extra.join(", ")}.` : ""),
      );
    }
    await ctx.rpc("acad_reorder", { p_kind: a.what, p_ids: a.ids });
    const title = new Map(current.map((c) => [c.id, c.title]));
    return { order: a.ids.map((id, i) => ({ n: i + 1, id, title: title.get(id) })) };
  },
});

export const ACADEMY_BUILDER_TOOLS: ToolDef[] = [
  courses,
  courseFull,
  courseSave,
  courseDelete,
  folderSave,
  folderDelete,
  lessonSave,
  lessonEdit,
  lessonFromArticle,
  quizSave,
  questionSave,
  questionDelete,
  stepDelete,
  reorder,
];
