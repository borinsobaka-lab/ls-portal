import * as React from "react";
import { MoreHorizontal, X } from "lucide-react";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

/**
 * Круглая кнопка в углу окна (решение владельца 2026-12-25): светло-серая
 * подложка видна всегда, при наведении, нажатии и с открытым меню — чуть
 * темнее. Ею сделаны крестик (`WindowCloseIcon` — у `DialogContent` и
 * `SheetContent` он уже есть), «⋯» (`WindowMenu`) и прочие иконки рядом с
 * крестиком; своих `<button>` в углу окна не рисуем.
 *
 * Место: крестик — `right-3 top-3` (телефон — `right-2 top-2`), соседняя
 * кнопка — `WINDOW_BUTTON_NEXT` (window-button-place.ts).
 */
const WindowButton = React.forwardRef<
  HTMLButtonElement,
  React.ButtonHTMLAttributes<HTMLButtonElement>
>(({ className, type, ...props }, ref) => (
  <button
    ref={ref}
    type={type ?? "button"}
    className={cn(
      "inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-foreground/[0.07] text-foreground/70 transition-colors hover:bg-foreground/[0.13] hover:text-foreground active:bg-foreground/[0.16] aria-expanded:bg-foreground/[0.13] aria-expanded:text-foreground aria-pressed:bg-primary aria-pressed:text-primary-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 max-sm:size-9 [&_svg]:size-4 [&_svg]:shrink-0 max-sm:[&_svg]:size-5",
      className,
    )}
    {...props}
  />
));
WindowButton.displayName = "WindowButton";

/** Содержимое крестика: иконка и подпись для экранного диктора. */
const WindowCloseIcon = () => (
  <>
    <X />
    <span className="sr-only">Закрыть</span>
  </>
);

/**
 * «⋯» рядом с крестиком: действия с тем, что открыто в окне. Пункты —
 * `ListItemButton`; нажатие на любой закрывает меню. На телефоне — лист снизу.
 */
function WindowMenu({
  label,
  className,
  children,
}: {
  /** Подпись кнопки: «Действия с задачей». */
  label: string;
  className?: string;
  children: React.ReactNode;
}) {
  const [open, setOpen] = React.useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <WindowButton aria-label={label} title={label} className={className}>
          <MoreHorizontal />
        </WindowButton>
      </PopoverTrigger>
      <PopoverContent
        mobileSheet
        align="end"
        className="w-60 p-1"
        onClick={(e) => {
          if ((e.target as HTMLElement).closest("button")) setOpen(false);
        }}
      >
        {children}
      </PopoverContent>
    </Popover>
  );
}

export { WindowButton, WindowCloseIcon, WindowMenu };
