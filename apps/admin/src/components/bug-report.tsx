import { lazy, Suspense, useState } from "react";
import { Bug } from "lucide-react";

import { buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { BUG_BUTTON_CLASS } from "@/lib/floating-layout";
import { cn } from "@/lib/utils";

// Форма — отдельным чанком: каркас портала (admin-shell) держим лёгким.
const BugReportForm = lazy(() => import("@/components/bug-report-form"));

/**
 * «Сообщить об ошибке» (решение владельца 2026-11-01): тёмная кнопка внизу
 * справа во всех разделах портала. Портал сам запоминает страницу, на которой
 * стоит человек (путь и заголовок), человек описывает, что не так.
 * На телефоне (до md) плавающей кнопки нет: «Нашли ошибку?» — в меню
 * разделов под профилем (решение владельца 2026-12-24). Рабочая
 * область оставляет под кнопкой запас (`.admin-main` в styles.css), поэтому
 * конец статьи или таблицы прокручивается из-под неё.
 */
export function BugReportButton({
  className,
  variant = "floating",
}: {
  className?: string;
  /**
   * header — кружок с обводкой в шапке, как прочие кнопки шапки (страницы во всю высоту: чаты);
   * stripe — компактная оранжевая кнопка «Идея или ошибка» в полосе «Раздел в разработке»
   * (решение владельца 2026-12-17, components/preview-mark.tsx);
   * menu — половина полоски под профилем в меню телефона (mobile-sections-menu.tsx),
   * вид задаёт меню.
   */
  variant?: "floating" | "header" | "stripe" | "menu";
}) {
  const [open, setOpen] = useState(false);
  // Фокус-группе (полоса раздела в разработке) — не только ошибки, но и идеи
  // (решение владельца 2026-12-25).
  const idea = variant === "stripe";
  const label = idea
    ? "Идея или ошибка"
    : variant === "menu"
      ? "Нашли ошибку?"
      : "Сообщить об ошибке";
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        onPointerEnter={() => void import("@/components/bug-report-form")}
        aria-label={label}
        title={label}
        className={cn(
          variant === "header"
            ? cn(buttonVariants({ variant: "outline", size: "icon" }), "shrink-0")
            : variant === "stripe"
              ? "inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full bg-orange-500 px-2.5 text-xs font-medium whitespace-nowrap text-white shadow-sm transition-colors hover:bg-orange-600 focus-visible:ring-2 focus-visible:ring-orange-400 focus-visible:ring-offset-1 focus-visible:outline-none"
              : variant === "floating" && cn(BUG_BUTTON_CLASS, "pointer-events-auto"),
          className,
        )}
      >
        <Bug
          className={
            variant === "header"
              ? undefined
              : variant === "stripe"
                ? "size-3.5"
                : variant === "menu"
                  ? "size-5 shrink-0"
                  : "size-4"
          }
        />
        {variant !== "header" && <span className="min-w-0 truncate">{label}</span>}
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-lg">
          {open && (
            <Suspense fallback={<div className="h-80" />}>
              <BugReportForm idea={idea} onDone={() => setOpen(false)} />
            </Suspense>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
