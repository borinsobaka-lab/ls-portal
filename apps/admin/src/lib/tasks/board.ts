/**
 * Логика канбан-досок задач без React: фиксированные этапы, порядок карточек,
 * пункты «⋯» этапа. Компоненты — `components/tasks/board-kit.tsx`.
 */
import { ArrowLeft, ArrowRight, CalendarDays, Pencil, Plus, Trash2 } from "lucide-react";

import type { TaskRow } from "@/lib/tasks/types";

/** Первый и последний этап каждой доски — их не удалить и не сдвинуть. */
export const INBOX_TITLE = "Входящие";
export const DONE_TITLE = "Готово";

export type StageSort = "deadline" | "created";

/** Порядок карточек этапа: по сроку (без срока — в конце) или по дате создания. */
export function sortBoardTasks<T extends Pick<TaskRow, "deadline" | "created_at" | "number">>(
  rows: T[],
  mode: StageSort,
): T[] {
  const by = (a: T, b: T) =>
    mode === "created"
      ? a.created_at.localeCompare(b.created_at) || a.number - b.number
      : (a.deadline ?? "\uffff").localeCompare(b.deadline ?? "\uffff") ||
        a.created_at.localeCompare(b.created_at) ||
        a.number - b.number;
  return [...rows].sort(by);
}

export type ColumnAction = {
  label: string;
  icon?: typeof Pencil;
  /** Галочка: выбранный порядок. */
  checked?: boolean;
  danger?: boolean;
  run: () => void;
};

/**
 * Пункты «⋯» этапа. Первый и последний («Входящие», «Готово») — только
 * сортировка.
 */
export function stageActions({
  index,
  total,
  sort,
  onRename,
  onShift,
  onSort,
  onDelete,
}: {
  index: number;
  total: number;
  /** Порядок этапа; нет — карточки стоят, как их разложили (сортировка разовая). */
  sort?: StageSort;
  onRename?: () => void;
  onShift?: (dir: -1 | 1) => void;
  onSort: (mode: StageSort) => void;
  onDelete?: () => void;
}): (ColumnAction | "-")[] {
  const fixed = index === 0 || index === total - 1;
  const out: (ColumnAction | "-")[] = [];
  if (!fixed) {
    if (onRename) out.push({ label: "Переименовать", icon: Pencil, run: onRename });
    // Сдвигаются только между «Входящими» и «Готово».
    if (onShift && index > 1)
      out.push({ label: "Сдвинуть влево", icon: ArrowLeft, run: () => onShift(-1) });
    if (onShift && index < total - 2)
      out.push({ label: "Сдвинуть вправо", icon: ArrowRight, run: () => onShift(1) });
    if (out.length) out.push("-");
  }
  out.push(
    {
      label: "Сортировать по дате выполнения",
      icon: CalendarDays,
      checked: sort === "deadline",
      run: () => onSort("deadline"),
    },
    {
      label: "Сортировать по дате создания",
      icon: Plus,
      checked: sort === "created",
      run: () => onSort("created"),
    },
  );
  if (!fixed && onDelete)
    out.push("-", { label: "Удалить этап", icon: Trash2, danger: true, run: onDelete });
  return out;
}
