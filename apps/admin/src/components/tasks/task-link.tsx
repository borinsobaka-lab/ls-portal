import type { MouseEvent, ReactNode } from "react";
import { Link } from "@tanstack/react-router";

import { openTaskWindow } from "@/lib/tasks/task-window";

/**
 * Ссылка на задачу: обычное нажатие открывает её окном поверх страницы
 * (как в «Задачах»), средняя кнопка и Ctrl/⌘ — страницей в новой вкладке.
 */
export function TaskLink({
  number,
  className,
  title,
  children,
}: {
  number: number;
  className?: string;
  title?: string;
  children: ReactNode;
}) {
  return (
    <Link
      to="/tasks/$number"
      params={{ number: String(number) }}
      className={className}
      title={title}
      onClick={(e: MouseEvent<HTMLAnchorElement>) => {
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        openTaskWindow({ number });
      }}
    >
      {children}
    </Link>
  );
}
