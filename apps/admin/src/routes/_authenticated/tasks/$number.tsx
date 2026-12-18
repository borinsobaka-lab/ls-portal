import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";

import { AdminShell } from "@/components/admin-shell";
import { TaskPageSkeleton } from "@/components/page-skeletons";
import { TaskCard } from "@/components/tasks/task-card";
import { TASK_PAGE_FRAME } from "@/components/tasks/task-bits";
import { Button } from "@/components/ui/button";
import { PORTAL_NAME } from "@/lib/brand";

/**
 * Задача своей страницей — постоянная ссылка `/tasks/1234` (бриф 16.1):
 * из уведомлений, «Скопировать ссылку». `?comment=<id>` — открыть на
 * комментарии (ссылка из уведомления о комментарии).
 */
export const Route = createFileRoute("/_authenticated/tasks/$number")({
  head: ({ params }) => ({ meta: [{ title: `Задача #${params.number} — ${PORTAL_NAME}` }] }),
  validateSearch: (s: Record<string, unknown>): { comment?: string } =>
    typeof s.comment === "string" && s.comment ? { comment: s.comment } : {},
  pendingComponent: TaskPageSkeleton,
  component: TaskRoute,
});

function TaskRoute() {
  const { number } = Route.useParams();
  const { comment } = Route.useSearch();
  const n = Number(number);
  return (
    <AdminShell
      title={`Задача #${number}`}
      actions={
        <Button variant="outline" asChild>
          <Link to="/tasks">
            <ArrowLeft className="size-4" /> Все задачи
          </Link>
        </Button>
      }
    >
      {/* Карточка — как в окне: слева содержимое со своей прокруткой, справа
          комментарии всегда на экране (высота — по экрану). */}
      {Number.isInteger(n) && n > 0 ? (
        <div className={TASK_PAGE_FRAME}>
          <TaskCard number={n} focusComment={comment} />
        </div>
      ) : (
        <p className="rounded-xl border bg-card p-4 text-muted-foreground">Нет такой задачи.</p>
      )}
    </AdminShell>
  );
}
