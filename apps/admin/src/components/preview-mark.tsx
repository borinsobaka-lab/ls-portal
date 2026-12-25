/**
 * Метки разделов в разработке (решение владельца 2026-12-16; какие разделы —
 * `PREVIEW_SECTIONS` в lib/nav-sections.ts): оранжевый кружок у иконки
 * раздела (`PreviewDot`, с 2026-12-17; была жёлтая иконка, до неё — гаечный
 * ключ) и оранжевая полоса под шапкой раздела (оранжевый — цвет
 * разработки, решение владельца 2026-12-17; под шапкой, а не внизу рабочей
 * области и не над нижней панелью телефона — решение владельца 2026-12-17)
 * — чтобы фокус-группа видела,
 * какие разделы готовы, а какие на тестировании. В полосе — компактная
 * оранжевая кнопка «Идея или ошибка» (решения владельца 2026-12-17, 2026-12-25).
 */
import { useRouterState } from "@tanstack/react-router";
import { Wrench } from "lucide-react";

import { BugReportButton } from "@/components/bug-report";
import { useRootFlag } from "@/hooks/use-root-flag";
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
 * Полоса под шапкой раздела в разработке. Высота постоянная: её вычитают
 * страницы с высотой по экрану (`--preview-stripe-h` в styles.css).
 */
function PreviewStripe({ className }: { className?: string }) {
  useRootFlag("preview-stripe");
  return (
    <div
      role="note"
      className={cn(
        "preview-stripe flex h-9 shrink-0 items-center gap-2 border-b border-orange-300 bg-orange-100 px-3 text-xs text-orange-950 sm:text-sm lg:px-4",
        className,
      )}
    >
      <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-orange-500 text-white">
        <Wrench className="size-3" strokeWidth={2.5} />
      </span>
      <span className="min-w-0 truncate">
        <span className="font-semibold">Раздел в разработке</span>
        <span className="max-sm:hidden">
          {" "}
          — тестовый доступ для фокус-группы. Есть идея или заметили ошибку — напишите:
        </span>
      </span>
      {/* Решение владельца 2026-12-17: кнопка прямо в полосе вместо текста «нажмите …». */}
      <BugReportButton variant="stripe" className="max-sm:ml-auto" />
    </div>
  );
}

/**
 * Полоса, если открытая страница — раздел в разработке: каркас страницы и
 * его болванка ставят её сразу под шапкой, на всех ширинах. `className` —
 * например, скрыть на телефоне вместе с шапкой (у переписки своя шапка).
 */
export function PreviewStripeHere({ className }: { className?: string }) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  return isPreviewSection(railSectionKey(pathname)) ? (
    <PreviewStripe className={className} />
  ) : null;
}
