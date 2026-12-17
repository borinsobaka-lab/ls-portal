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
import { cn } from "@/lib/utils";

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
export function PreviewStripe({ bar = false, className }: { bar?: boolean; className?: string }) {
  return (
    <div
      role="note"
      // data-page / data-bar — для `--preview-stripe-h` в styles.css.
      data-page={bar ? undefined : ""}
      data-bar={bar ? "" : undefined}
      className={cn(
        "preview-stripe flex h-9 shrink-0 items-center gap-2 border-t border-amber-300 bg-amber-100 px-3 text-xs text-amber-950 sm:text-sm lg:px-4",
        className,
      )}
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

/**
 * Полоса, если открытая страница — раздел в разработке (каркас страницы и его
 * болванка). На телефоне её нет: там полосу рисует нижняя панель
 * (`MobileTabBar`) — одна на портал, над панелью. Страница и её болванка
 * сменяют друг друга при переходе, и полоса над панелью то пропадала, то
 * появлялась — панель «мигала» (замечание владельца 2026-12-17).
 */
export function PreviewStripeHere() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  return isPreviewSection(railSectionKey(pathname)) ? (
    <PreviewStripe className="max-md:hidden" />
  ) : null;
}
