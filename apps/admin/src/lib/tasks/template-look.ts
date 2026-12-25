/**
 * Вид шаблона задачи: иконка на цветной подложке (решение владельца
 * 2026-12-25 — вместо картинки). Наборы — общие на портал: иконки
 * `lib/mark-icons.ts`, цвета `lib/palette.ts`; в базе — ключи
 * (`task_templates.icon`, `color`). Показ — components/tasks/template-icon.tsx.
 */
import { markIconKey, type MarkIconKey } from "@/lib/mark-icons";
import { PALETTE, PALETTE_BASE, paletteKey, type PaletteKey } from "@/lib/palette";

export type TemplateLook = { icon: MarkIconKey; color: PaletteKey };

/**
 * Что показать: выбранное, а у шаблона без своего вида — чек-лист на цвете,
 * который считается от id: соседние карточки всё равно отличаются.
 */
export function templateLook(t: {
  id: string;
  icon: string | null;
  color: string | null;
}): TemplateLook {
  let h = 0;
  for (const ch of t.id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return {
    icon: t.icon ? markIconKey(t.icon) : "clipboard-check",
    color: paletteKey(t.color) ?? PALETTE[h % PALETTE_BASE].key,
  };
}
