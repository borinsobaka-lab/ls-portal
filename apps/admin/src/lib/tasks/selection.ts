/** Выбор строк таблицы задач для массовых действий (components/tasks/task-bulk.tsx). */
import { useState } from "react";

/** Сколько задач меняется за один вызов (предел task_bulk). */
export const BULK_LIMIT = 200;

export type TaskSelection = {
  ids: ReadonlySet<string>;
  toggle: (ids: string[], on: boolean) => void;
};

export function useTaskSelection(): TaskSelection & { clear: () => void } {
  const [ids, setIds] = useState<ReadonlySet<string>>(new Set());
  return {
    ids,
    toggle: (list, on) =>
      setIds((prev) => {
        const next = new Set(prev);
        for (const id of list) {
          if (on) next.add(id);
          else next.delete(id);
        }
        return next;
      }),
    clear: () => setIds(new Set()),
  };
}
