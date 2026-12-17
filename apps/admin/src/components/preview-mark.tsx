/**
 * Метки разделов в разработке (решение владельца 2026-12-16; какие разделы —
 * `PREVIEW_SECTIONS` в lib/nav-sections.ts): оранжевый кружок у иконки
 * раздела (`PreviewDot`, с 2026-12-17; была жёлтая иконка, до неё — гаечный
 * ключ) и оранжевая полоса внизу рабочей области (оранжевый — цвет
 * разработки, решение владельца 2026-12-17) (не под шапкой —
 * решение владельца 2026-12-16) — чтобы фокус-группа видела,
 * какие разделы готовы, а какие на тестировании.
 */
import { useRouterState } from "@tanstack/react-router";
import { Wrench } from "lucide-react";

import { isPreviewSection, railSectionKey } from "@/lib/nav-sections";
import { cn } from "@/lib/utils";

/**
 * Метка раздела в разработке у его иконки — оранжевый кружок справа внизу
 * (решение владельца 2026-12-17: вместо жёлтой иконки; рейка, нижняя панель
 * и меню телефона). Родитель — `relative`; кольцо — цвета подложки
 * (`className`, например `ring-rail`), чтобы кружок не сливался с иконкой.
 */
export function PreviewDot({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "pointer-events-none absolute -right-1 -bottom-0.5 size-2 rounded-full bg-orange-500 ring-2",
        className,
      )}
    />
  );
}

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
        "preview-stripe flex h-9 shrink-0 items-center gap-2 border-t border-orange-300 bg-orange-100 px-3 text-xs text-orange-950 sm:text-sm lg:px-4",
        className,
      )}
    >
      <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-orange-500 text-white">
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
