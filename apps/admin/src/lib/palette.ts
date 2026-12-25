/**
 * Общая палитра меток портала: этапы «Моего плана», папки чатов,
 * подложки иконок шаблонов задач. Ключи —
 * как в базе (`task_plan_columns_color_check`, `chat_folders_color_check`,
 * `task_templates_color_check`).
 */
export const PALETTE = [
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

export type PaletteKey = (typeof PALETTE)[number]["key"];

/** Цвет по ключу; неизвестный или пустой — null. */
export function paletteHex(key: string | null | undefined): string | null {
  return PALETTE.find((c) => c.key === key)?.hex ?? null;
}
