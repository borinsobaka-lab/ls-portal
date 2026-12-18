import { useEffect, useRef } from "react";
import { useRouterState } from "@tanstack/react-router";

import { TaskModal } from "@/components/tasks/task-card";
import { closeTaskWindow, useTaskWindow } from "@/lib/tasks/task-window";

/**
 * Окно задачи поверх любой страницы портала (`openTaskWindow`): из
 * уведомлений, всплывающих карточек и пушей задача открывается так же, как в
 * «Задачах». Отдельный чанк — грузится, когда окно впервые открыли. Переход
 * на другую страницу (ссылка из карточки) окно закрывает.
 */
export function TaskWindowHost() {
  const w = useTaskWindow();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const first = useRef(pathname);
  useEffect(() => {
    if (first.current === pathname) return;
    first.current = pathname;
    closeTaskWindow();
  }, [pathname]);
  return <TaskModal number={w?.number} focusComment={w?.comment} onClose={closeTaskWindow} />;
}
