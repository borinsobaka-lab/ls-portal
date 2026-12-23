import { useEffect, useRef } from "react";
import { useRouterState } from "@tanstack/react-router";

import { TaskModal } from "@/components/tasks/task-card";
import { NewTaskDialog } from "@/components/tasks/task-form";
import {
  closeTaskCopy,
  closeTaskWindow,
  useTaskCopy,
  useTaskWindow,
} from "@/lib/tasks/task-window";

/**
 * Окно задачи поверх любой страницы портала (`openTaskWindow`): из
 * уведомлений, всплывающих карточек и пушей задача открывается так же, как в
 * «Задачах». Отдельный чанк — грузится, когда окно впервые открыли. Переход
 * на другую страницу (ссылка из карточки) окно закрывает. Здесь же —
 * «Копия задачи» (`openTaskCopy`): из карточки и из меню карточки на досках.
 */
export function TaskWindowHost() {
  const w = useTaskWindow();
  const copy = useTaskCopy();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const first = useRef(pathname);
  useEffect(() => {
    if (first.current === pathname) return;
    first.current = pathname;
    closeTaskWindow();
    closeTaskCopy();
  }, [pathname]);
  return (
    <>
      <TaskModal number={w?.number} focusComment={w?.comment} onClose={closeTaskWindow} />
      <NewTaskDialog open={!!copy} onClose={closeTaskCopy} copyOf={copy ?? undefined} />
    </>
  );
}
