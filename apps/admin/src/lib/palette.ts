/**
 * Одна палитра на весь портал (решение владельца 2026-12-25): папки чатов,
 * темы групп, этапы досок, проекты, теги задач и базы знаний, календари и
 * события. Выбор — `components/color-grid.tsx`. Первые десять видны сразу,
 * вторые десять — по «Показать больше». Ключи — как в базе (`palette_colors()`).
 * Не из палитры — только там, где задают любой цвет (`ui/color-input.tsx`).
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
  // Насыщенные — здесь и все девять прежних цветов проектов: у заведённых
  // проектов цвет не меняется и виден в палитре выбранным.
  { key: "green-dark", label: "Тёмно-зелёный", hex: "#16a34a" },
  { key: "yellow-dark", label: "Горчичный", hex: "#ca8a04" },
  { key: "orange-dark", label: "Рыжий", hex: "#ea580c" },
  { key: "red-dark", label: "Алый", hex: "#dc2626" },
  { key: "purple-dark", label: "Тёмно-фиолетовый", hex: "#7c3aed" },
  { key: "blue-dark", label: "Тёмно-синий", hex: "#3e63dd" },
  { key: "teal", label: "Бирюзовый", hex: "#0d9488" },
  { key: "lime-dark", label: "Оливковый", hex: "#6b8e23" },
  { key: "pink-dark", label: "Малиновый", hex: "#db2777" },
  { key: "gray-dark", label: "Графитовый", hex: "#475569" },
] as const;

export type PaletteKey = (typeof PALETTE)[number]["key"];

/** Сколько цветов видно до «Показать больше». */
export const PALETTE_BASE = 10;

export const PALETTE_KEYS = PALETTE.map((c) => c.key) as [PaletteKey, ...PaletteKey[]];

/** Ключи прежних наборов (темы групп, календари) → ближайший цвет палитры. */
const OLD_KEYS: Record<string, PaletteKey> = { amber: "yellow", violet: "purple-dark" };

/** Ключ палитры: свой, прежний — ближайшим; неизвестный или пустой — null. */
export function paletteKey(key: string | null | undefined): PaletteKey | null {
  if (!key) return null;
  return PALETTE.find((c) => c.key === key)?.key ?? OLD_KEYS[key] ?? null;
}

/** Цвет по ключу; неизвестный или пустой — null. */
export function paletteHex(key: string | null | undefined): string | null {
  const k = paletteKey(key);
  return PALETTE.find((c) => c.key === k)?.hex ?? null;
}

/** Ключ по #rrggbb — у проекта хранится сам цвет; не из палитры — null. */
export function paletteKeyOfHex(hex: string | null | undefined): PaletteKey | null {
  return PALETTE.find((c) => c.hex === hex?.toLowerCase())?.key ?? null;
}

/** Текст и значок на заливке цветом: тёмный на светлых, белый на остальных. */
export function textOnColor(hex: string): string {
  const n = parseInt(hex.slice(1, 7), 16);
  if (Number.isNaN(n)) return "#fff";
  const lum = (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  return lum > 0.55 ? "#1F2937" : "#fff";
}
