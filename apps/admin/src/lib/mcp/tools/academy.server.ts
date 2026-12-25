import { blocksToMarkdown } from "../markdown";
import { zonedIso } from "../time";
import { defineTool, withNeeds, zId, type ToolDef } from "../tool";
import { ACADEMY_BUILDER_TOOLS } from "./academy-builder.server";
import {
  ATTEMPT_HELP,
  courseUrl,
  LESSON_PARTS_HELP,
  lessonPage,
  PROGRESS_HELP,
  QUESTION_KIND_LABEL,
  read,
  zCourseId,
  zLessonMaxChars,
  zLessonOffset,
} from "./academy-common.server";
import { ACADEMY_TEAM_TOOLS } from "./academy-team.server";

/**
 * «Академия». Здесь — то, что видит ученик: свои курсы, шаги, текст урока,
 * свои попытки тестов (`acad_my_courses`, `acad_course_view`, `acad_lesson`,
 * `acad_attempt`). Проходить урок и тест за сотрудника агент не может —
 * инструментов для `acad_lesson_complete`, `acad_quiz_start`,
 * `acad_quiz_submit` нет намеренно (MCP.md, решение 8). Команде — каталог и
 * конструктор (`academy-builder.server.ts`), назначения, проверка и отчёты
 * (`academy-team.server.ts`).
 */

const SELF_STUDY =
  "Пройти урок (отметить изученным) и сдать тест сотрудник должен сам в портале — у агента таких действий нет; дайте ему ссылку url.";

type MyCourse = {
  course_id: string;
  title: string;
  description: string;
  folder_title: string | null;
  due_date: string | null;
  started_at: string | null;
  completed_at: string | null;
  steps_total: number;
  steps_done: number;
  status: string;
  overdue: boolean;
};
type Access = {
  is_admin: boolean;
  can_create: boolean;
  can_review: boolean;
  my_courses: number;
  my_open: number;
  to_review: number;
  new_completions: number;
};
type CourseView = {
  course: {
    id: string;
    title: string;
    description: string;
    status: string;
    sequential: boolean;
    pass_percent: number;
    folder_title: string | null;
  };
  learner: boolean;
  due_date: string | null;
  started_at: string | null;
  completed_at: string | null;
  overdue: boolean;
  steps: {
    id: string;
    kind: "lesson" | "quiz";
    title: string;
    state: string;
    attempts: number;
    last_attempt_id: string | null;
    last_percent: number | null;
    questions: number;
    pass_percent: number | null;
    locked: boolean;
  }[];
};
type Attempt = {
  id: string;
  status: string;
  attempt_no: number;
  score: number;
  max_score: number;
  percent: number;
  pass_percent: number;
  submitted_at: string;
  reviewed_at: string | null;
  review_comment: string;
  reviewed_by_name: string | null;
  user_id: string;
  user_name: string | null;
  course_id: string;
  course_title: string | null;
  step_id: string;
  step_title: string | null;
  full: boolean;
  answers: {
    id: string;
    question_id: string | null;
    question: {
      kind: string;
      text: string;
      options?: { id: string; text: string; correct?: boolean }[];
      points: number;
      explanation?: string;
    };
    answer: { options?: string[]; text?: string; file?: string | null } | null;
    correct: boolean | null;
    score: number | null;
    comment: string;
    carried: boolean;
  }[];
};

const STEP_STATE: Record<string, string> = {
  todo: "не пройден",
  done: "урок изучен",
  passed: "тест сдан",
  review: "ответы на проверке",
  failed: "тест не сдан",
};

const myCourses = defineTool({
  name: "academy_my_courses",
  section: "academy",
  title: "Мои курсы",
  description: `Курсы «Академии», назначенные сотруднику: название, папка, срок (due_date), просрочен ли, сколько
    шагов пройдено, когда начат и пройден; сначала непройденные и просроченные. ${PROGRESS_HELP} В ответе и права
    сотрудника в «Академии» (team): создаёт ли курсы, проверяет ли ответы, сколько попыток ждут его проверки.
    Шаги курса — academy_course. ${SELF_STUDY}`,
  input: {},
  async run(_a, ctx) {
    const [courses, access, tz] = await Promise.all([
      ctx.rpc<MyCourse[]>("acad_my_courses"),
      ctx.rpc<Access>("acad_access"),
      ctx.timeZone(),
    ]);
    const rows = courses ?? [];
    return {
      total: rows.length,
      not_completed: rows.filter((c) => !c.completed_at).length,
      courses: rows.map((c) => ({
        course_id: c.course_id,
        title: c.title,
        description: c.description,
        folder: c.folder_title,
        status: c.status,
        overdue: c.overdue || undefined,
        due_date: c.due_date,
        steps: `${c.steps_done}/${c.steps_total}`,
        started_at: zonedIso(c.started_at, tz),
        completed_at: zonedIso(c.completed_at, tz),
        url: courseUrl.learner(ctx, c.course_id),
      })),
      team:
        access && (access.is_admin || access.can_create || access.can_review)
          ? {
              admin: access.is_admin || undefined,
              creates_courses: access.can_create || undefined,
              reviews_answers: access.can_review || undefined,
              attempts_to_review: access.can_review ? access.to_review : undefined,
              new_completions: access.can_review ? access.new_completions : undefined,
            }
          : undefined,
      note:
        rows.length === 0 ? "Сотруднику не назначено ни одного опубликованного курса" : undefined,
      url: ctx.link("/academy"),
    };
  },
});

const course = defineTool({
  name: "academy_course",
  section: "academy",
  title: "Курс: шаги и ход",
  description: `Курс глазами ученика: описание, проходной процент, срок и шаги по порядку — урок или тест, пройден ли
    (state), закрыт ли шаг (locked: в курсе «по порядку» сначала проходят предыдущие), число вопросов теста,
    число попыток и id последней (подробности — academy_attempt). Текст урока — academy_lesson. Открыт тому,
    кому курс назначен, и команде «Академии» (ей — без хода; вопросы с ответами — academy_course_full). Как и
    открытие курса в портале, вызов отмечает назначенный курс начатым (статус «проходит», время последней
    активности) — вызывайте, когда сотрудник просит показать именно этот курс, а не для обзора (обзор —
    academy_my_courses). ${SELF_STUDY}`,
  input: { course_id: zCourseId },
  async run(a, ctx) {
    const [view, tz] = await Promise.all([
      ctx.rpc<CourseView>("acad_course_view", { p_course: a.course_id }),
      ctx.timeZone(),
    ]);
    const c = view.course;
    return {
      course_id: c.id,
      title: c.title,
      description: c.description,
      folder: c.folder_title,
      course_status: c.status,
      mode: view.learner ? "курс назначен сотруднику" : "просмотр команды — курс не назначен",
      sequential: c.sequential ? "шаги проходят по порядку" : "шаги в любом порядке",
      pass_percent: c.pass_percent,
      due_date: view.due_date,
      overdue: view.overdue || undefined,
      started_at: zonedIso(view.started_at, tz),
      completed_at: zonedIso(view.completed_at, tz),
      steps: (view.steps ?? []).map((s, i) => ({
        n: i + 1,
        step_id: s.id,
        kind: s.kind === "quiz" ? "тест" : "урок",
        title: s.title,
        state: view.learner ? (STEP_STATE[s.state] ?? s.state) : undefined,
        locked: s.locked || undefined,
        questions: s.kind === "quiz" ? s.questions : undefined,
        pass_percent: s.kind === "quiz" ? (s.pass_percent ?? c.pass_percent) : undefined,
        attempts: s.attempts || undefined,
        last_attempt_id: s.last_attempt_id,
        last_percent: s.last_percent,
        url: courseUrl.learner(ctx, c.id, s.id),
      })),
      url: courseUrl.learner(ctx, c.id),
    };
  },
});

const lesson = defineTool({
  name: "academy_lesson",
  section: "academy",
  title: "Текст урока",
  description: `Текст урока курса в Markdown — чтобы пересказать, найти ответ на вопрос сотрудника или помочь
    разобраться в материале. Картинки, файлы и видео урока видны метками {{block:…}} — смотреть их в портале.
    Открыт ученику (если шаг не закрыт порядком прохождения) и команде «Академии». Чтение урока агентом НЕ
    отмечает его пройденным. ${LESSON_PARTS_HELP} ${SELF_STUDY} step_id — из academy_course.`,
  input: {
    step_id: zId("id урока — поле step_id из academy_course или academy_course_full"),
    offset: zLessonOffset,
    max_chars: zLessonMaxChars,
  },
  async run(a, ctx) {
    const row = await ctx.rpc<{ id: string; title: string; content: unknown; course_id: string }>(
      "acad_lesson",
      { p_step: a.step_id },
    );
    // Версия текста — для правки (academy_lesson_save / _edit); таблицу шагов читает только команда.
    const { data: meta } = await ctx.db
      .from("acad_steps")
      .select("content_updated_at")
      .eq("id", row.id)
      .maybeSingle<{ content_updated_at: string | null }>();
    const page = lessonPage(blocksToMarkdown(row.content), a.offset, a.max_chars);
    return {
      step_id: row.id,
      course_id: row.course_id,
      title: row.title,
      url: courseUrl.learner(ctx, row.course_id, row.id),
      note: "Урок не отмечен пройденным: «Изучено» сотрудник нажимает сам в портале",
      version: meta?.content_updated_at,
      ...page,
      text: page.text || (page.total_chars === 0 ? "(урок пока пуст)" : ""),
    };
  },
});

const attempt = defineTool({
  name: "academy_attempt",
  section: "academy",
  title: "Попытка теста: ответы и результат",
  description: `Попытка теста по id: результат (баллы, процент, проходной), комментарий проверяющего и ответы по
    вопросам — что выбрано или написано, верно ли, комментарий. ${ATTEMPT_HELP} Ученик видит только свои попытки
    и, как в портале, не видит верные варианты у вопросов, где ошибся (пересдаются только они); команда
    «Академии» видит попытку любого ученика с верными вариантами и критериями свободных ответов. id попытки —
    last_attempt_id из academy_course, очередь проверки (academy_review_queue), пройденные курсы, отчёт по
    сотруднику. Начать или сдать тест за сотрудника нельзя.`,
  input: { attempt_id: zId("id попытки теста") },
  async run(a, ctx) {
    const [t, tz] = await Promise.all([
      ctx.rpc<Attempt>("acad_attempt", { p_attempt: a.attempt_id }),
      ctx.timeZone(),
    ]);
    // Эталон и критерии свободных ответов — команде (таблица вопросов под RLS, как в портале).
    const notes = new Map<string, string>();
    const openIds = t.full
      ? t.answers.flatMap((x) =>
          x.question.kind === "open" && x.question_id ? [x.question_id] : [],
        )
      : [];
    if (openIds.length > 0) {
      const rows =
        (await read<{ id: string; review_notes: string }[]>(
          ctx.db.from("acad_questions").select("id, review_notes").in("id", openIds),
        )) ?? [];
      for (const r of rows) if (r.review_notes) notes.set(r.id, r.review_notes);
    }
    return {
      attempt_id: t.id,
      course: { id: t.course_id, title: t.course_title },
      test: { step_id: t.step_id, title: t.step_title },
      learner: t.full ? { id: t.user_id, name: t.user_name ?? "Сотрудник" } : undefined,
      attempt_no: t.attempt_no,
      status: t.status,
      score: `${t.score} из ${t.max_score}`,
      percent: t.percent,
      pass_percent: t.pass_percent,
      submitted_at: zonedIso(t.submitted_at, tz),
      reviewed_at: zonedIso(t.reviewed_at, tz),
      reviewed_by: t.reviewed_by_name,
      review_comment: t.review_comment,
      answers: t.answers.map((x, i) => {
        const q = x.question;
        const chosen = new Set(x.answer?.options ?? []);
        return {
          n: i + 1,
          answer_id: x.id,
          kind: QUESTION_KIND_LABEL[q.kind] ?? q.kind,
          question: q.text,
          points: q.points,
          options:
            q.kind === "open"
              ? undefined
              : (q.options ?? []).map((o) => ({
                  text: o.text,
                  chosen: chosen.has(o.id) || undefined,
                  // Отметки «верный» база ученику не отдаёт там, где он ошибся.
                  correct: o.correct,
                })),
          answer_text: x.answer?.text,
          answer_file: x.answer?.file ? "приложен файл — открыть в портале" : undefined,
          result:
            x.correct === null
              ? "ждёт проверки"
              : x.carried
                ? "засчитан в прошлой попытке"
                : x.correct
                  ? "верно"
                  : "неверно",
          score: x.score,
          comment: x.comment,
          explanation: t.full || x.correct === false ? q.explanation : undefined,
          review_notes: x.question_id ? notes.get(x.question_id) : undefined,
        };
      }),
      url: t.full ? courseUrl.review(ctx, t.id) : courseUrl.attempt(ctx, t.id),
    };
  },
});

const TEAM = ["academy.create", "academy.review"] as const;
/** Каталог и курс целиком читает вся команда, остальное в конструкторе — «создаёт курсы». */
const TEAM_READS = new Set(["academy_courses", "academy_course_full"]);
const REVIEW_ONLY = new Set([
  "academy_review_queue",
  "academy_review_submit",
  "academy_completions",
  "academy_completion_mark_seen",
]);
const CREATE_ONLY = new Set(["academy_assign", "academy_unassign"]);

export const ACADEMY_TOOLS: ToolDef[] = [
  myCourses,
  course,
  lesson,
  attempt,
  // Конструктор курсов, назначения, проверка и отчёты — команде «Академии».
  ...withNeeds(ACADEMY_BUILDER_TOOLS, ["academy.create"]).map((t) =>
    TEAM_READS.has(t.name) ? { ...t, needs: TEAM } : t,
  ),
  ...withNeeds(ACADEMY_TEAM_TOOLS, TEAM).map((t) =>
    REVIEW_ONLY.has(t.name)
      ? { ...t, needs: ["academy.review"] as const }
      : CREATE_ONLY.has(t.name)
        ? { ...t, needs: ["academy.create"] as const }
        : t,
  ),
];
