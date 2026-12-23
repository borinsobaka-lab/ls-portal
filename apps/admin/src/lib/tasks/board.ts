/**
 * Логика канбан-досок задач без React: фиксированные этапы, порядок карточек,
 * пункты «⋯» этапа. Компоненты — `components/tasks/board-kit.tsx`.
 */
import { ArrowLeft, ArrowRight, CalendarDays, Pencil, Plus, Trash2 } from "lucide-react";

import type { TaskRow } from "@/lib/tasks/types";

/** Первый и последний этап каждой доски — их не удалить и не сдвинуть. */
export const INBOX_TITLE = "Входящие";
export const DONE_TITLE = "Готово";

/**
 * Их цвет — всегда один (решение владельца 2026-12-23): первый этап голубой,
 * «Готово» зелёное; ключи `STAGE_COLORS`. Цвет выбирают только своим этапам.
 */
export const INBOX_COLOR = "sky";
export const DONE_COLOR = "green";

export type StageSort = "deadline" | "created";

/**
 * Цвета своих этапов «Моего плана» (решение владельца 2026-12-18, по образцу
 * его таск-трекера): полоска сверху колонки. Ключи — как в базе
 * (`task_plan_columns_color_check`).
 */
export const STAGE_COLORS = [
  { key: "green", label: "Зелёный", hex: "#74cc9a" },
  { key: "yellow", label: "Жёлтый", hex: "#efcf5e" },
  { key: "orange", label: "Оранжевый", hex: "#f2a66a" },
  { key: "red", label: "Красный", hex: "#e87a6e" },
  { key: "purple", label: "Фиолетовый", hex: "#a193e8" },
  { key: "blue", label: "Синий", hex: "#6a9cf6" },
  { key: "sky", label: "Голубой", hex: "#82c0de" },
  { key: "lime", label: "Салатовый", hex: "#a3c95e" },
  { key: "pink", label: "Розовый", hex: "#d97cb8" },
  { key: "gray", label: "Серый", hex: "#8a93a3" },
] as const;

/** Цвет этапа по ключу; неизвестный или пустой — null. */
export function stageColorHex(key: string | null | undefined): string | null {
  return STAGE_COLORS.find((c) => c.key === key)?.hex ?? null;
}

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
