import { createFileRoute, redirect } from "@tanstack/react-router";

import { TasksPlanPageSkeleton } from "@/components/page-skeletons";

/**
 * «Сроки» убраны (решение владельца 2026-12-18: дублировали «Мой план»).
 * Старые ссылки и закладки ведут в «Мой план».
 */
export const Route = createFileRoute("/_authenticated/tasks/deadlines")({
  pendingComponent: TasksPlanPageSkeleton,
  beforeLoad: () => {
    throw redirect({ to: "/tasks/plan", replace: true });
  },
});
