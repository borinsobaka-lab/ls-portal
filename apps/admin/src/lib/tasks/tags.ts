/**
 * Цвета тегов задач: плотная плашка цвета палитры портала (`lib/palette.ts`) с
 * тёмным текстом того же тона (на сером — белым) — над названием задачи.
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
  mint: "#1c5546",
  sand: "#553d17",
  peach: "#6b3416",
  rose: "#662a3b",
  lilac: "#43306f",
  indigo: "#1f2560",
  teal: "#11443f",
  olive: "#42421a",
  plum: "#432055",
  coffee: "#48291d",
};

export function taskTagColor(key: string | null | undefined) {
  const k = paletteKey(key) ?? "gray";
  return { key: k, bg: PALETTE.find((c) => c.key === k)!.hex, fg: TEXT[k] ?? "#ffffff" };
}

/** Цвет нового тега: следующий по кругу основных, кроме серого. */
export function nextTagColor(count: number): PaletteKey {
  return PALETTE[count % (PALETTE_BASE - 1)].key;
}
