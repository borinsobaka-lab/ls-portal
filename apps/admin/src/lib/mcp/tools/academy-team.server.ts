import { z } from "zod/v4";

import { zonedIso } from "../time";
import { defineTool, ToolError, zDate, zId, zLimit, type ToolContext, type ToolDef } from "../tool";
import {
  ATTEMPT_HELP,
  courseUrl,
  CREATOR_ONLY,
  loadCourse,
  PROGRESS_HELP,
  read,
  TEAM_ONLY,
  write,
  writeRows,
  zCourseId,
} from "./academy-common.server";

/**
 * «Академия» — назначения, ход учеников, проверка ответов и отчёты (команде).
 * Назначения портал пишет таблицей `acad_assignments` под RLS
 * (components/academy/assignment-form.tsx) — так же и здесь; остальное — RPC
 * `acad_*` с проверкой прав в базе.
 */

type Assignment = {
  id: string;
  course_id: string;
  subject_type: "user" | "role" | "access_role" | "unit" | "position";
  user_id: string | null;
  role: "owner" | "admin" | "trainer" | null;
  studio_ids: string[] | null;
  access_role_id: string | null;
  unit_id: string | null;
  position_id: string | null;
  with_subunits: boolean;
  due_date: string | null;
  due_days: number | null;
  created_at: string;
};
type ReportRow = {
  user_id: string;
  full_name: string | null;
  assigned_at: string;
  due_date: string | null;
  started_at: string | null;
  completed_at: string | null;
  last_activity_at: string | null;
  steps_total: number;
  steps_done: number;
  attempts: number;
  avg_percent: number | null;
  status: string;
  overdue: boolean;
};
type UnitRow = { id: string; parent_id: string | null; name: string; sort_order: number };
type Named = { id: string; name: string };

const ASSIGNMENT_COLUMNS =
  "id, course_id, subject_type, user_id, role, studio_ids, access_role_id, unit_id, position_id, with_subunits, due_date, due_days, created_at";
const REVIEWER_ONLY =
  "Нужно право «Академия: проверяет ответы» (или администратор «Академии») — остальным база откажет.";
const CLUB_ROLE: Record<string, string> = {
  owner: "Владельцы",
  admin: "Администраторы",
  trainer: "Тренеры",
};
const norm = (v: string) => v.toLowerCase().replace(/ё/g, "е");
const who = (id: string, name: string | null) => ({ id, name: name?.trim() || "Сотрудник" });

function dueText(a: Pick<Assignment, "due_date" | "due_days">): string {
  if (a.due_date) return `до ${a.due_date}`;
  if (a.due_days) return `${a.due_days} дн. с назначения`;
  return "без срока";
}

/** Справочники, которыми называют назначения: подразделения, должности, роли портала. */
async function loadSubjects(ctx: ToolContext) {
  const [units, positions, roles] = await Promise.all([
    read<UnitRow[]>(
      ctx.db
        .from("org_units")
        .select("id, parent_id, name, sort_order")
        .order("sort_order")
        .order("name"),
    ),
    read<Named[]>(
      ctx.db.from("org_positions").select("id, name").order("sort_order").order("name"),
    ),
    read<Named[]>(
      ctx.db
        .from("access_roles")
        .select("id, name")
        .is("personal_user_id", null)
        .order("sort_order"),
    ),
  ]);
  const unitById = new Map((units ?? []).map((u) => [u.id, u]));
  const unitPath = (id: string): string => {
    const parts: string[] = [];
    let cur = unitById.get(id);
    for (let i = 0; cur && i < 20; i++) {
      parts.unshift(cur.name);
      cur = cur.parent_id ? unitById.get(cur.parent_id) : undefined;
    }
    return parts.join(" / ");
  };
  return {
    units: units ?? [],
    positions: positions ?? [],
    roles: roles ?? [],
    unitPath,
    positionName: new Map((positions ?? []).map((p) => [p.id, p.name])),
    roleName: new Map((roles ?? []).map((r) => [r.id, r.name])),
  };
}

async function assignmentViews(ctx: ToolContext, list: Assignment[]) {
  const [subjects, names, studios] = await Promise.all([
    list.some((a) => a.subject_type !== "user" && a.subject_type !== "role")
      ? loadSubjects(ctx)
      : null,
    ctx.people(list.map((a) => a.user_id)),
    list.some((a) => a.subject_type === "role" && a.studio_ids?.length)
      ? read<Named[]>(ctx.db.from("studios").select("id, name"))
      : null,
  ]);
  const studioName = new Map((studios ?? []).map((s) => [s.id, s.name]));
  const tz = await ctx.timeZone();
  return list.map((a) => {
    const to =
      a.subject_type === "user"
        ? (names[a.user_id ?? ""] ?? "Сотрудник")
        : a.subject_type === "unit"
          ? `Подразделение «${subjects?.unitPath(a.unit_id ?? "") || "—"}»${a.with_subunits ? " и ниже" : ""}`
          : a.subject_type === "position"
            ? `Должность «${subjects?.positionName.get(a.position_id ?? "") ?? "—"}»`
            : a.subject_type === "access_role"
              ? `Роль портала «${subjects?.roleName.get(a.access_role_id ?? "") ?? "—"}»`
              : `${CLUB_ROLE[a.role ?? "admin"]} ${
                  a.studio_ids?.length
                    ? `клубов ${a.studio_ids.map((id) => `«${studioName.get(id) ?? "клуб"}»`).join(", ")}`
                    : "всех клубов"
                }`;
    return {
      assignment_id: a.id,
      to,
      rule: a.subject_type === "user" ? undefined : true,
      user_id: a.user_id,
      due: dueText(a),
      assigned_at: zonedIso(a.created_at, tz),
    };
  });
}

// ================================================================ назначения

const assignOptions = defineTool({
  name: "academy_assign_options",
  section: "academy",
  title: "Кому можно назначить курс",
  description: `Справочники для academy_assign: подразделения (с путём от верхнего), должности и роли портала — с id.
    Курс назначают человеку (id — people_find) или правилом: всем в подразделении (и ниже), всем с должностью,
    всем с ролью портала — тогда курс получают и те, кто попадёт под правило позже.`,
  input: {},
  async run(_a, ctx) {
    const s = await loadSubjects(ctx);
    return {
      units: s.units.map((u) => ({ id: u.id, name: s.unitPath(u.id) })),
      positions: s.positions,
      roles: s.roles,
    };
  },
});

const learners = defineTool({
  name: "academy_course_learners",
  section: "academy",
  title: "Назначения и ход учеников курса",
  description: `Вкладка «Ученики» курса: кому курс назначен (assignments: человек или правило — подразделение,
    должность, роль; срок) и как идёт каждый ученик (learners: статус, срок, просрочка, сколько шагов пройдено,
    попыток тестов, средний процент, последняя активность). ${PROGRESS_HELP} Попытки ученика — academy_report_person.
    ${TEAM_ONLY}`,
  input: {
    course_id: zCourseId,
    status: z
      .enum(["not_started", "in_progress", "review", "completed", "overdue"])
      .optional()
      .describe("Только ученики с этим ходом (overdue — просрочившие)"),
    limit: zLimit(300, 100),
    offset: z.number().int().min(0).default(0).describe("Сколько учеников пропустить"),
  },
  async run(a, ctx) {
    const report =
      (await ctx.rpc<ReportRow[]>("acad_course_report", { p_course: a.course_id })) ?? [];
    const [course, assignments, tz] = await Promise.all([
      loadCourse(ctx, a.course_id),
      read<Assignment[]>(
        ctx.db
          .from("acad_assignments")
          .select(ASSIGNMENT_COLUMNS)
          .eq("course_id", a.course_id)
          .order("created_at"),
      ),
      ctx.timeZone(),
    ]);
    const rows = report.filter((r) =>
      !a.status ? true : a.status === "overdue" ? r.overdue : r.status === a.status,
    );
    const count = (status: string) => report.filter((r) => r.status === status).length;
    return {
      course: { id: course.id, title: course.title, status: course.status },
      assignments: await assignmentViews(ctx, assignments ?? []),
      summary: {
        learners: report.length,
        completed: count("completed"),
        in_progress: count("in_progress"),
        review: count("review"),
        not_started: count("not_started"),
        overdue: report.filter((r) => r.overdue).length,
      },
      learners: rows.slice(a.offset, a.offset + a.limit).map((r) => ({
        user: who(r.user_id, r.full_name),
        status: r.status,
        overdue: r.overdue || undefined,
        due_date: r.due_date,
        steps: `${r.steps_done}/${r.steps_total}`,
        attempts: r.attempts || undefined,
        avg_percent: r.avg_percent,
        assigned_at: zonedIso(r.assigned_at, tz),
        started_at: zonedIso(r.started_at, tz),
        completed_at: zonedIso(r.completed_at, tz),
        last_activity_at: zonedIso(r.last_activity_at, tz),
      })),
      has_more: rows.length > a.offset + a.limit || undefined,
      note:
        course.status === "published" ? undefined : "Курс не опубликован — ученики его не видят",
      url: courseUrl.builder(ctx, course.id),
    };
  },
});

const assign = defineTool({
  name: "academy_assign",
  section: "academy",
  title: "Назначить курс",
  description: `Назначает курс ученикам — что-то одно: людям (user_ids), подразделению (unit_id; with_subunits — и
    всем подразделениям ниже), должности (position_id) или роли портала (access_role_id); id — people_find и
    academy_assign_options. Срок: due_date — до даты, due_days — столько дней с назначения, without_due — без
    срока; ничего не указано — срок курса по умолчанию, если он задан. Уже назначенных пропускает. Ученик увидит
    курс в «Моих курсах», только когда курс опубликован; уведомление ему не приходит. ${CREATOR_ONLY}`,
  write: true,
  input: {
    course_id: zCourseId,
    user_ids: z
      .array(zId("id человека из people_find"))
      .min(1)
      .max(200)
      .optional()
      .describe("Кому назначить — люди"),
    unit_id: zId("Подразделение (id из academy_assign_options)").optional(),
    with_subunits: z.boolean().default(true).describe("С unit_id: назначить и подразделениям ниже"),
    position_id: zId("Должность (id из academy_assign_options)").optional(),
    access_role_id: zId("Роль портала (id из academy_assign_options)").optional(),
    due_date: zDate("Пройти до этой даты").optional(),
    due_days: z
      .number()
      .int()
      .min(1)
      .max(365)
      .optional()
      .describe("Пройти за столько дней с назначения"),
    without_due: z.boolean().default(false).describe("Назначить без срока"),
  },
  async run(a, ctx) {
    const targets = [a.user_ids, a.unit_id, a.position_id, a.access_role_id].filter(Boolean);
    if (targets.length !== 1) {
      throw new ToolError(
        "Укажите, кому назначить, — что-то одно: user_ids, unit_id, position_id или access_role_id",
      );
    }
    if ([a.due_date, a.due_days, a.without_due || undefined].filter(Boolean).length > 1) {
      throw new ToolError("Срок — что-то одно: due_date, due_days или without_due");
    }
    const course = await loadCourse(ctx, a.course_id);
    const term = a.without_due
      ? { due_date: null, due_days: null }
      : a.due_date
        ? { due_date: a.due_date, due_days: null }
        : { due_date: null, due_days: a.due_days ?? course.default_due_days };
    const existing =
      (await read<Assignment[]>(
        ctx.db.from("acad_assignments").select(ASSIGNMENT_COLUMNS).eq("course_id", course.id),
      )) ?? [];

    let rows: Record<string, unknown>[];
    let skipped: string[] = [];
    if (a.user_ids) {
      const ids = [...new Set(a.user_ids)];
      const has = new Set(existing.filter((e) => e.subject_type === "user").map((e) => e.user_id));
      const names = await ctx.people(ids);
      skipped = ids.filter((id) => has.has(id)).map((id) => names[id] ?? "Сотрудник");
      rows = ids
        .filter((id) => !has.has(id))
        .map((user_id) => ({ course_id: course.id, subject_type: "user", user_id, ...term }));
    } else {
      const subjects = await loadSubjects(ctx);
      const type = a.unit_id ? "unit" : a.position_id ? "position" : "access_role";
      const id = (a.unit_id ?? a.position_id ?? a.access_role_id)!;
      const known =
        type === "unit"
          ? subjects.units.some((u) => u.id === id)
          : type === "position"
            ? subjects.positionName.has(id)
            : subjects.roleName.has(id);
      if (!known) {
        throw new ToolError(
          "Подразделение, должность или роль с таким id не найдены — список в academy_assign_options",
        );
      }
      const same = existing.some(
        (e) =>
          e.subject_type === type &&
          (e.unit_id ?? e.position_id ?? e.access_role_id) === id &&
          (type !== "unit" || e.with_subunits === a.with_subunits),
      );
      if (same) skipped = ["такое правило уже есть"];
      rows = same
        ? []
        : [
            {
              course_id: course.id,
              subject_type: type,
              unit_id: type === "unit" ? id : null,
              position_id: type === "position" ? id : null,
              access_role_id: type === "access_role" ? id : null,
              with_subunits: type === "unit" ? a.with_subunits : false,
              ...term,
            },
          ];
    }
    const created =
      rows.length > 0
        ? ((await write<Assignment[]>(
            ctx.db.from("acad_assignments").insert(rows).select(ASSIGNMENT_COLUMNS),
          )) ?? [])
        : [];
    return {
      course: { id: course.id, title: course.title, status: course.status },
      assigned: await assignmentViews(ctx, created),
      skipped_already_assigned: skipped,
      note:
        course.status === "published"
          ? undefined
          : "Курс не опубликован: ученики увидят его после публикации (academy_course_save, status: published)",
      url: courseUrl.builder(ctx, course.id),
    };
  },
});

const unassign = defineTool({
  name: "academy_unassign",
  section: "academy",
  title: "Снять назначение курса",
  description: `Удаляет назначение курса (assignment_id из academy_course_learners): человек или все, кто получал
    курс по этому правилу, перестают его видеть в «Моих курсах», если курс не назначен им иначе. Их ход и попытки
    тестов сохраняются и вернутся при новом назначении. ${CREATOR_ONLY}`,
  write: true,
  destructive: true,
  input: { assignment_id: zId("id назначения из academy_course_learners") },
  async run(a, ctx) {
    const before = await read<Assignment>(
      ctx.db
        .from("acad_assignments")
        .select(ASSIGNMENT_COLUMNS)
        .eq("id", a.assignment_id)
        .maybeSingle(),
    );
    if (!before) throw new ToolError("Назначение не найдено или нет доступа [acad_not_found]");
    const [view] = await assignmentViews(ctx, [before]);
    await writeRows(
      ctx.db.from("acad_assignments").delete().eq("id", before.id).select("id"),
      "Назначение",
    );
    return { removed: true, course_id: before.course_id, to: view.to, due: view.due };
  },
});

// ================================================================ проверка

const reviewQueue = defineTool({
  name: "academy_review_queue",
  section: "academy",
  title: "Ответы на проверку",
  description: `Очередь проверки: попытки тестов, где свободные ответы учеников ждут оценки, от старых к новым —
    кто, курс, тест, сколько ответов проверить. Свои попытки проверяющему не показываются. Ответы попытки с
    критериями — academy_attempt, оценить — academy_review_submit. ${REVIEWER_ONLY}`,
  input: { limit: zLimit(200, 50) },
  async run(a, ctx) {
    const rows =
      (await ctx.rpc<
        {
          attempt_id: string;
          user_id: string;
          full_name: string | null;
          course_id: string;
          course_title: string;
          step_title: string;
          attempt_no: number;
          submitted_at: string;
          open_answers: number;
        }[]
      >("acad_review_queue")) ?? [];
    const tz = await ctx.timeZone();
    return {
      total: rows.length,
      attempts: rows.slice(0, a.limit).map((r) => ({
        attempt_id: r.attempt_id,
        learner: who(r.user_id, r.full_name),
        course: r.course_title,
        test: r.step_title,
        attempt_no: r.attempt_no,
        answers_to_review: r.open_answers,
        submitted_at: zonedIso(r.submitted_at, tz),
        url: courseUrl.review(ctx, r.attempt_id),
      })),
      note: rows.length === 0 ? "Ответов на проверку нет" : undefined,
      url: ctx.link("/academy/review"),
    };
  },
});

const reviewSubmit = defineTool({
  name: "academy_review_submit",
  section: "academy",
  title: "Проверить ответы попытки",
  description: `Завершает проверку попытки теста: каждому свободному ответу, который ждёт проверки, ставится
    «верно» или «неверно» (correct) и, если нужно, комментарий ученику; нужно оценить ВСЕ ждущие ответы попытки
    сразу (answer_id и «ждёт проверки» — в academy_attempt). К уже проверенным ответам можно добавить только
    комментарий (без correct). После этого база считает баллы и итог — сдан или не сдан; изменить оценку потом
    нельзя, ученик видит результат и комментарии сразу. Решение по каждому ответу принимает проверяющий:
    предложите оценку по критериям (review_notes) и отправляйте только после его подтверждения. Свою попытку
    проверить нельзя. ${REVIEWER_ONLY}`,
  write: true,
  destructive: true,
  input: {
    attempt_id: zId("id попытки из academy_review_queue"),
    grades: z
      .array(
        z.object({
          answer_id: zId("id ответа — answer_id из academy_attempt"),
          correct: z
            .boolean()
            .optional()
            .describe(
              "Верно (true) или неверно (false) — обязательно для ответа, ждущего проверки",
            ),
          comment: z.string().max(2000).optional().describe("Комментарий ученику к этому ответу"),
        }),
      )
      .min(1)
      .max(200)
      .describe("Оценки ответов"),
    comment: z.string().max(4000).optional().describe("Общий комментарий ученику к попытке"),
  },
  async run(a, ctx) {
    const status = await ctx.rpc<string>("acad_review_submit", {
      p_attempt: a.attempt_id,
      p_grades: a.grades.map((g) => ({
        answer_id: g.answer_id,
        ...(g.correct === undefined ? {} : { correct: g.correct }),
        ...(g.comment === undefined ? {} : { comment: g.comment.trim() }),
      })),
      p_comment: a.comment?.trim() ?? "",
    });
    const t = await ctx.rpc<{
      percent: number;
      pass_percent: number;
      score: number;
      max_score: number;
      user_id: string;
      user_name: string | null;
      course_title: string | null;
      step_title: string | null;
    }>("acad_attempt", { p_attempt: a.attempt_id });
    return {
      attempt_id: a.attempt_id,
      status,
      result: status === "passed" ? "тест сдан" : "тест не сдан",
      score: `${t.score} из ${t.max_score}`,
      percent: t.percent,
      pass_percent: t.pass_percent,
      learner: who(t.user_id, t.user_name),
      course: t.course_title,
      test: t.step_title,
      url: courseUrl.review(ctx, a.attempt_id),
    };
  },
});

type Completion = {
  course_id: string;
  course_title: string;
  user_id: string;
  full_name: string | null;
  completed_at: string;
  seen: boolean;
  is_new: boolean;
  avg_percent: number | null;
  tests: {
    step_title: string;
    attempt_id: string;
    attempt_no: number;
    status: string;
    percent: number;
  }[];
};

const completions = defineTool({
  name: "academy_completions",
  section: "academy",
  title: "Пройденные курсы",
  description: `Кто прошёл курсы за последние 90 дней (вкладка «Пройденные курсы» в «Проверке»), от новых к старым:
    сотрудник, курс, когда, средний процент и последняя попытка каждого теста (attempt_id — для academy_attempt).
    new — проверяющий ещё не отмечал это прохождение просмотренным (у каждого проверяющего отметки свои). Свои
    прохождения не показываются. ${ATTEMPT_HELP} ${REVIEWER_ONLY}`,
  input: {
    only_new: z.boolean().default(false).describe("Только непросмотренные"),
    course_id: zId("Только прохождения этого курса").optional(),
    limit: zLimit(200, 50),
  },
  async run(a, ctx) {
    const all = (await ctx.rpc<Completion[]>("acad_completions")) ?? [];
    const rows = all.filter(
      (r) => (!a.only_new || !r.seen) && (!a.course_id || r.course_id === a.course_id),
    );
    const tz = await ctx.timeZone();
    return {
      total: rows.length,
      new_total: all.filter((r) => r.is_new).length,
      completions: rows.slice(0, a.limit).map((r) => ({
        learner: who(r.user_id, r.full_name),
        course: { id: r.course_id, title: r.course_title },
        completed_at: zonedIso(r.completed_at, tz),
        new: r.seen ? undefined : true,
        avg_percent:
          r.avg_percent === null ? undefined : Math.round(Number(r.avg_percent) * 10) / 10,
        tests: (r.tests ?? []).map((t) => ({
          test: t.step_title,
          attempt_id: t.attempt_id,
          attempt_no: t.attempt_no,
          status: t.status,
          percent: t.percent,
        })),
      })),
      url: ctx.link("/academy/review?tab=completed"),
    };
  },
});

const completionSeen = defineTool({
  name: "academy_completion_mark_seen",
  section: "academy",
  title: "Отметить прохождение просмотренным",
  description: `Отмечает прохождение курса просмотренным этим проверяющим: одно (course_id и user_id из
    academy_completions) или все за 90 дней (all: true). Отметка личная — убирает прохождение из его счётчика
    «новых»; снять её нельзя. Вызывайте по просьбе сотрудника. ${REVIEWER_ONLY}`,
  write: true,
  idempotent: true,
  input: {
    course_id: zId("Курс (вместе с user_id)").optional(),
    user_id: zId("Сотрудник, прошедший курс (вместе с course_id)").optional(),
    all: z.boolean().default(false).describe("Отметить все прохождения за 90 дней"),
  },
  async run(a, ctx) {
    const one = !!(a.course_id && a.user_id);
    if (a.all === one || (!a.all && !one)) {
      throw new ToolError("Передайте course_id вместе с user_id (одно прохождение) либо all: true");
    }
    const marked = await ctx.rpc<number>(
      "acad_completion_mark_seen",
      a.all ? {} : { p_course: a.course_id, p_user: a.user_id },
    );
    return { marked: marked ?? 0 };
  },
});

// ================================================================ отчёты

const reportPeople = defineTool({
  name: "academy_report_people",
  section: "academy",
  title: "Отчёт по сотрудникам",
  description: `Обучение по людям (вкладка «Сотрудники» отчёта «Академии»): у каждого, кому назначены
    опубликованные курсы, — сколько курсов, пройдено, проходит, не начато, на проверке, просрочено и когда была
    последняя активность; сначала те, у кого больше просрочено. Курсы и попытки одного человека —
    academy_report_person; по курсам — academy_courses. ${TEAM_ONLY}`,
  input: {
    query: z.string().max(200).optional().describe("Поиск по имени"),
    only_overdue: z.boolean().default(false).describe("Только те, у кого есть просроченные курсы"),
    limit: zLimit(300, 100),
    offset: z.number().int().min(0).default(0).describe("Сколько строк пропустить"),
  },
  async run(a, ctx) {
    const all =
      (await ctx.rpc<
        {
          user_id: string;
          full_name: string | null;
          courses: number;
          completed: number;
          in_progress: number;
          not_started: number;
          review: number;
          overdue: number;
          last_activity_at: string | null;
        }[]
      >("acad_people_overview")) ?? [];
    const words = norm(a.query ?? "")
      .split(/\s+/)
      .filter(Boolean);
    const rows = all.filter(
      (r) =>
        (!a.only_overdue || r.overdue > 0) &&
        words.every((w) => norm(r.full_name ?? "").includes(w)),
    );
    const tz = await ctx.timeZone();
    return {
      total: rows.length,
      people: rows.slice(a.offset, a.offset + a.limit).map((r) => ({
        user: who(r.user_id, r.full_name),
        courses: r.courses,
        completed: r.completed,
        in_progress: r.in_progress,
        not_started: r.not_started,
        review: r.review,
        overdue: r.overdue,
        last_activity_at: zonedIso(r.last_activity_at, tz),
      })),
      has_more: rows.length > a.offset + a.limit || undefined,
      url: ctx.link("/academy/report?tab=people"),
    };
  },
});

const reportPerson = defineTool({
  name: "academy_report_person",
  section: "academy",
  title: "Обучение сотрудника",
  description: `Все курсы одного сотрудника и их ход (в том числе неопубликованные и архивные), и его попытки
    тестов от новых к старым (attempt_id — для academy_attempt). ${PROGRESS_HELP} ${ATTEMPT_HELP} id человека —
    people_find. ${TEAM_ONLY} Свои курсы сотрудник смотрит через academy_my_courses.`,
  input: {
    user_id: zId("id сотрудника из people_find"),
    attempts_limit: zLimit(200, 30),
  },
  async run(a, ctx) {
    const p = await ctx.rpc<{
      user_id: string;
      full_name: string | null;
      courses: {
        course_id: string;
        title: string;
        status: string;
        overdue: boolean;
        due_date: string | null;
        started_at: string | null;
        completed_at: string | null;
        steps_total: number;
        steps_done: number;
        avg_percent: number | null;
      }[];
      attempts: {
        id: string;
        course_title: string;
        step_title: string;
        attempt_no: number;
        status: string;
        percent: number;
        submitted_at: string;
      }[];
    }>("acad_person", { p_user: a.user_id });
    const tz = await ctx.timeZone();
    return {
      user: who(p.user_id, p.full_name),
      courses: (p.courses ?? []).map((c) => ({
        course_id: c.course_id,
        title: c.title,
        status: c.status,
        overdue: c.overdue || undefined,
        due_date: c.due_date,
        steps: `${c.steps_done}/${c.steps_total}`,
        avg_percent: c.avg_percent,
        started_at: zonedIso(c.started_at, tz),
        completed_at: zonedIso(c.completed_at, tz),
      })),
      attempts_total: (p.attempts ?? []).length,
      attempts: (p.attempts ?? []).slice(0, a.attempts_limit).map((t) => ({
        attempt_id: t.id,
        course: t.course_title,
        test: t.step_title,
        attempt_no: t.attempt_no,
        status: t.status,
        percent: t.percent,
        submitted_at: zonedIso(t.submitted_at, tz),
      })),
      note: (p.courses ?? []).length === 0 ? "Этому сотруднику курсы не назначены" : undefined,
    };
  },
});

const reportQuestions = defineTool({
  name: "academy_report_questions",
  section: "academy",
  title: "Разбор ошибок по вопросам курса",
  description: `Вкладка «Ошибки» курса: по каждому вопросу тестов — сколько проверенных ответов дано, сколько из них
    неверных (и доля), сколько людей отвечали; сначала вопросы, где ошибаются чаще. Помогает найти непонятный
    вопрос или слабое место урока. Сам вопрос с вариантами — academy_course_full. ${TEAM_ONLY}`,
  input: { course_id: zCourseId, limit: zLimit(300, 100) },
  async run(a, ctx) {
    const rows =
      (await ctx.rpc<
        {
          question_id: string;
          step_id: string;
          step_title: string;
          text: string;
          kind: string;
          answers: number;
          wrong: number;
          people: number;
        }[]
      >("acad_question_stats", { p_course: a.course_id })) ?? [];
    const share = (r: { answers: number; wrong: number }) => (r.answers ? r.wrong / r.answers : 0);
    const sorted = [...rows].sort((x, y) => share(y) - share(x) || y.wrong - x.wrong);
    return {
      total: rows.length,
      questions: sorted.slice(0, a.limit).map((r) => ({
        question_id: r.question_id,
        test: r.step_title,
        kind: r.kind,
        text: r.text,
        answers: r.answers,
        wrong: r.wrong,
        wrong_percent: r.answers ? Math.round(share(r) * 100) : undefined,
        people: r.people,
      })),
      note: rows.every((r) => r.answers === 0) ? "Проверенных ответов пока нет" : undefined,
      url: courseUrl.builder(ctx, a.course_id),
    };
  },
});

export const ACADEMY_TEAM_TOOLS: ToolDef[] = [
  assignOptions,
  learners,
  assign,
  unassign,
  reviewQueue,
  reviewSubmit,
  completions,
  completionSeen,
  reportPeople,
  reportPerson,
  reportQuestions,
];
