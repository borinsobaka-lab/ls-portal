import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { GraduationCap } from "lucide-react";

import { AdminShell } from "@/components/admin-shell";
import { AcadEmpty, CourseCover, ProgressBadge, ProgressBar } from "@/components/academy/parts";
import { AcademyMyPageSkeleton } from "@/components/page-skeletons";
import { Button } from "@/components/ui/button";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { acadMyCoursesQuery } from "@/lib/academy/data";
import { dueLabel, plural, progressPercent } from "@/lib/academy/logic";
import type { AcadMyCourse } from "@/lib/academy/types";
import { formatDate, todayISO } from "@/lib/format";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/academy/")({
  head: () => ({ meta: [{ title: "Мои курсы — Академия — LadyFitPro" }] }),
  pendingComponent: AcademyMyPageSkeleton,
  component: MyCoursesPage,
});

/**
 * «Академия» → «Мои курсы»: курсы, назначенные сотруднику (людям или
 * ролью), — сначала непройденные и просроченные. Схема —
 * db/migrations/2026-10-25_zzzzzzz_academy.sql (acad_my_courses).
 */
function MyCoursesPage() {
  const access = useAdminAccess();
  const { data, isLoading } = useQuery(acadMyCoursesQuery);
  const team =
    !!access?.academy?.is_admin || !!access?.academy?.can_create || !!access?.academy?.can_review;
  const courses = data ?? [];
  const open = courses.filter((c) => c.status !== "completed");
  const done = courses.filter((c) => c.status === "completed");

  return (
    <AdminShell title="Мои курсы">
      <div className="mx-auto max-w-4xl space-y-6">
        {isLoading ? null : courses.length === 0 ? (
          <AcadEmpty
            title="Вам пока не назначено ни одного курса"
            action={
              team ? (
                <Button asChild variant="outline">
                  <Link to="/academy/courses">Перейти к курсам</Link>
                </Button>
              ) : undefined
            }
          >
            Когда руководитель назначит курс, он появится здесь — со сроком, если он есть.
          </AcadEmpty>
        ) : (
          <>
            {open.length > 0 && <CourseList title="Нужно пройти" courses={open} />}
            {done.length > 0 && <CourseList title="Пройдено" courses={done} />}
          </>
        )}
      </div>
    </AdminShell>
  );
}

/**
 * Список курсов строками (решение владельца 2026-12-17): курс без обложки —
 * значок 48 px, а не заглушка в полкарточки; обложка — миниатюрой слева.
 * Порядок — из базы (`acad_my_courses`: просроченные, затем по сроку).
 */
function CourseList({ title, courses }: { title: string; courses: AcadMyCourse[] }) {
  return (
    <section className="space-y-3">
      <h2 className="text-sm font-semibold text-muted-foreground">
        {title}: {courses.length}
      </h2>
      <ul className="space-y-2">
        {courses.map((c) => (
          <li key={c.course_id}>
            <CourseRow course={c} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function CourseRow({ course: c }: { course: AcadMyCourse }) {
  const due = c.status === "completed" ? null : dueLabel(c.due_date, todayISO());
  const pct = progressPercent(c.steps_done, c.steps_total);
  return (
    <Link
      to="/academy/my/$courseId"
      params={{ courseId: c.course_id }}
      className="group flex items-start gap-4 rounded-lg border bg-background p-4 outline-none transition-colors hover:border-ring/40 focus-visible:ring-2 focus-visible:ring-ring sm:items-center"
    >
      {c.cover ? (
        // 16:9 — как просят загружать обложку: целиком, без обрезки.
        <CourseCover cover={c.cover} className="aspect-[16/9] w-24 shrink-0 rounded-md sm:w-32" />
      ) : (
        <span className="flex size-12 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
          <GraduationCap className="size-6" />
        </span>
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-3 sm:flex-row sm:items-center sm:gap-6">
        <div className="min-w-0 flex-1 space-y-0.5">
          {c.folder_title && (
            <p className="truncate text-xs font-semibold text-brand-on-light">{c.folder_title}</p>
          )}
          <p className="font-semibold leading-snug">{c.title}</p>
          {c.description && (
            <p className="line-clamp-1 text-sm text-muted-foreground">{c.description}</p>
          )}
        </div>
        <div className="w-full shrink-0 space-y-1.5 sm:w-56">
          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>
              {c.steps_done} из {c.steps_total} {plural(c.steps_total, ["шага", "шагов", "шагов"])}
            </span>
            <ProgressBadge status={c.status} overdue={c.overdue} />
          </div>
          <ProgressBar value={pct} />
          <p
            className={cn(
              "text-xs",
              due?.overdue ? "font-medium text-destructive" : "text-muted-foreground",
            )}
          >
            {c.status === "completed"
              ? `Пройден ${formatDate(c.completed_at)}`
              : (due?.text ?? "Без срока")}
          </p>
        </div>
      </div>
    </Link>
  );
}
