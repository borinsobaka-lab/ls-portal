/**
 * Цвета тегов задач (решение владельца 2026-12-18, как метки в его таск-трекере):
 * плотная цветная плашка с тёмным текстом того же тона — над названием задачи.
 * Ключи — те же, что принимает база (`task_tag_save`, набор тегов базы знаний),
 * поэтому миграция не нужна; null и незнакомый ключ — серый.
 */
export const TASK_TAG_COLORS = [
  { key: "green", label: "Зелёный", bg: "#4bce97", fg: "#164b35" },
  { key: "yellow", label: "Жёлтый", bg: "#f5cd47", fg: "#533f04" },
  { key: "orange", label: "Оранжевый", bg: "#fea362", fg: "#702e00" },
  { key: "red", label: "Красный", bg: "#f87168", fg: "#5d1f1a" },
  { key: "purple", label: "Фиолетовый", bg: "#9f8fef", fg: "#352c63" },
  { key: "blue", label: "Синий", bg: "#579dff", fg: "#09326c" },
  { key: "teal", label: "Бирюзовый", bg: "#6cc3e0", fg: "#164555" },
  { key: "pink", label: "Розовый", bg: "#e774bb", fg: "#50253f" },
  { key: "gray", label: "Серый", bg: "#8590a2", fg: "#ffffff" },
] as const;

export type TaskTagColorKey = (typeof TASK_TAG_COLORS)[number]["key"];

const GRAY = TASK_TAG_COLORS[TASK_TAG_COLORS.length - 1];

export function taskTagColor(key: string | null | undefined) {
  return TASK_TAG_COLORS.find((c) => c.key === key) ?? GRAY;
}

/** Цвет нового тега: следующий по кругу после уже заведённых. */
export function nextTagColor(count: number): TaskTagColorKey {
  return TASK_TAG_COLORS[count % (TASK_TAG_COLORS.length - 1)].key;
}
