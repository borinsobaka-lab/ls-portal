import { createFileRoute, redirect } from "@tanstack/react-router";

import { TasksPageSkeleton } from "@/components/page-skeletons";

/**
 * Страницы «Все проекты» нет (решение владельца 2026-12-18): проекты — в
 * боковом меню «Задач», там же «Новый проект» и архив. Старые ссылки и
 * закладки ведут в «Задачи».
 */
export const Route = createFileRoute("/_authenticated/tasks/projects/")({
  pendingComponent: TasksPageSkeleton,
  beforeLoad: () => {
    throw redirect({ to: "/tasks", replace: true });
  },
});
