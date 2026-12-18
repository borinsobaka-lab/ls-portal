import { createFileRoute } from "@tanstack/react-router";

import { TasksPlanPageSkeleton } from "@/components/page-skeletons";
import { AssignmentsBoard } from "@/components/tasks/assignments-board";
import { PORTAL_NAME } from "@/lib/brand";

type Search = { task?: number };

/** «Задачи» → «Мои поручения»: доска задач, которые я поставил другим. */
export const Route = createFileRoute("/_authenticated/tasks/assigned")({
  head: () => ({ meta: [{ title: `Мои поручения — ${PORTAL_NAME}` }] }),
  validateSearch: (raw: Record<string, unknown>): Search => {
    const n = Number(raw.task);
    return Number.isInteger(n) && n > 0 ? { task: n } : {};
  },
  pendingComponent: TasksPlanPageSkeleton,
  component: AssignedRoute,
});

function AssignedRoute() {
  const { task } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <AssignmentsBoard
      task={task}
      onTask={(n) => void navigate({ search: (s) => ({ ...s, task: n }) })}
    />
  );
}
