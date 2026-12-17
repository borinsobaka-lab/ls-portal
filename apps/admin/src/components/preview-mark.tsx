/**
 * Метки разделов в разработке (решение владельца 2026-12-16; какие разделы —
 * `PREVIEW_SECTIONS` в lib/nav-sections.ts): жёлтая иконка раздела в рейке
 * (с 2026-12-17; был гаечный ключ) и цветная полоса внизу рабочей области (не под шапкой —
 * решение владельца 2026-12-16) — чтобы фокус-группа видела,
 * какие разделы готовы, а какие на тестировании.
 */
import { useRouterState } from "@tanstack/react-router";
import { Wrench } from "lucide-react";

import { isPreviewSection, railSectionKey } from "@/lib/nav-sections";

/**
 * Цвет иконки раздела в разработке в рейке — как у «Разработки»
 * (решение владельца 2026-12-17: вместо гаечного ключа у иконки).
 */
export const PREVIEW_ICON_CLASS = "text-yellow-300";

/**
 * Полоса внизу рабочей области раздела в разработке. Высота постоянная:
 * на неё поднимаются плавающие кнопки (`--preview-stripe-h` в styles.css,
 * `FLOATING_STACK_CLASS`).
 */
export function PreviewStripe() {
  return (
    <div
      role="note"
      className="preview-stripe flex h-9 shrink-0 items-center gap-2 border-t border-amber-300 bg-amber-100 px-3 text-xs text-amber-950 sm:text-sm lg:px-4"
    >
      <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-amber-400">
        <Wrench className="size-3" strokeWidth={2.5} />
      </span>
      <span className="min-w-0">
        <span className="font-semibold">Раздел в разработке</span>
        <span className="max-sm:hidden">
          {" "}
          — тестовый доступ для фокус-группы. Заметили ошибку — нажмите «Сообщить об ошибке».
        </span>
        <span className="sm:hidden"> — тестовый доступ</span>
      </span>
    </div>
  );
}

/** Полоса, если открытая страница — раздел в разработке (каркас и его болванка). */
export function PreviewStripeHere() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  return isPreviewSection(railSectionKey(pathname)) ? <PreviewStripe /> : null;
}
