/**
 * Одна палитра на весь портал (решение владельца 2026-12-25): папки чатов,
 * темы групп, этапы досок, проекты, шаблоны и теги задач и базы знаний, календари и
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
  // «Показать больше» — такие же нежные (решение владельца 2026-12-25).
  { key: "mint", label: "Мятный", hex: "#8fd9c4" },
  { key: "sand", label: "Песочный", hex: "#d9b98a" },
  { key: "peach", label: "Персиковый", hex: "#f5bfa0" },
  { key: "rose", label: "Нежно-розовый", hex: "#eeb0c0" },
  { key: "lilac", label: "Лавандовый", hex: "#c9b8ee" },
  { key: "indigo", label: "Индиго", hex: "#8088d8" },
  { key: "teal", label: "Бирюзовый", hex: "#5fb8b0" },
  { key: "olive", label: "Оливковый", hex: "#b5b56a" },
  { key: "plum", label: "Сиреневый", hex: "#b98ccf" },
  { key: "coffee", label: "Кофейный", hex: "#b8978a" },
] as const;

export type PaletteKey = (typeof PALETTE)[number]["key"];

/** Сколько цветов видно до «Показать больше». */
export const PALETTE_BASE = 10;

export const PALETTE_KEYS = PALETTE.map((c) => c.key) as [PaletteKey, ...PaletteKey[]];

/** Ключи прежних наборов (темы групп, календари) → ближайший цвет палитры. */
const OLD_KEYS: Record<string, PaletteKey> = { amber: "yellow", violet: "indigo" };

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

/**
 * Цвет иконки в тёмном меню без подложки (папки чатов): чуть светлее самого
 * цвета — тёмные (синий, серый) на фоне меню терялись.
 */
export const menuIconColor = (color: string) => `color-mix(in oklab, ${color} 72%, white)`;

/** Ключ по #rrggbb — у проекта хранится сам цвет; не из палитры — null. */
export function paletteKeyOfHex(hex: string | null | undefined): PaletteKey | null {
  return PALETTE.find((c) => c.hex === hex?.toLowerCase())?.key ?? null;
}

/**
 * Иконка на подложке: один тон палитры, светлый и насыщенный — шаблон задачи,
 * кружок в шапке проекта. Тёмную иконку на заливке цветом не ставим.
 */
export const PALETTE_TONES: Record<PaletteKey, [background: string, color: string]> = {
  green: ["#d3f3e1", "#0f8a52"],
  yellow: ["#fbeebb", "#a87500"],
  orange: ["#ffe1c8", "#d1630f"],
  red: ["#fdd9d4", "#d23b2b"],
  purple: ["#e4dfff", "#6a4fe0"],
  blue: ["#d7e5ff", "#1f62e0"],
  sky: ["#d3ecf8", "#0f7fae"],
  lime: ["#e3f2c3", "#5c8a0c"],
  pink: ["#fbdaee", "#c93594"],
  gray: ["#e3e6ec", "#566072"],
  mint: ["#d3f5eb", "#1b8f76"],
  sand: ["#f5e8d2", "#a3762c"],
  peach: ["#ffe4d6", "#cf6a3a"],
  rose: ["#fde0e7", "#c95474"],
  lilac: ["#ede6fd", "#8562d0"],
  indigo: ["#dfe2fb", "#4450bd"],
  teal: ["#d0f0ed", "#14807a"],
  olive: ["#eeeecb", "#7a7a1f"],
  plum: ["#f0e0f7", "#8d4cab"],
  coffee: ["#efe3de", "#85584a"],
};

/** Текст и значок на заливке цветом: тёмный на светлых, белый на остальных. */
export function textOnColor(hex: string): string {
  const n = parseInt(hex.slice(1, 7), 16);
  if (Number.isNaN(n)) return "#fff";
  const lum = (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  return lum > 0.55 ? "#1F2937" : "#fff";
}
