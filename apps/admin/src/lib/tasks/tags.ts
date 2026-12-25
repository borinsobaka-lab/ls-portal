/**
 * Цвета тегов задач: плотная плашка цвета палитры портала (`lib/palette.ts`) с
 * тёмным текстом того же тона (на насыщенных — белым) — над названием задачи.
 * Ключи проверяет база (`task_tag_save`); null и незнакомый ключ — серый.
 */
import { PALETTE, PALETTE_BASE, paletteKey, type PaletteKey } from "@/lib/palette";

const TEXT: Partial<Record<PaletteKey, string>> = {
  green: "#164b35",
  yellow: "#533f04",
  orange: "#702e00",
  red: "#5d1f1a",
  purple: "#352c63",
  blue: "#09326c",
  sky: "#164555",
  lime: "#37471f",
  pink: "#50253f",
};

export function taskTagColor(key: string | null | undefined) {
  const k = paletteKey(key) ?? "gray";
  return { key: k, bg: PALETTE.find((c) => c.key === k)!.hex, fg: TEXT[k] ?? "#ffffff" };
}

/** Цвет нового тега: следующий по кругу основных, кроме серого. */
export function nextTagColor(count: number): PaletteKey {
  return PALETTE[count % (PALETTE_BASE - 1)].key;
}
