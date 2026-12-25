/**
 * Единый выбор цвета портала из общей палитры (`lib/palette.ts`; решение
 * владельца 2026-12-25): папка и тема чатов, этап доски, проект, тег,
 * календарь, событие. Видны десять цветов, ещё десять — «Показать больше»
 * (сразу, если выбран один из них). Любой цвет — `ui/color-input.tsx`.
 */
import { useState } from "react";
import { Check, ChevronDown, X } from "lucide-react";

import { PALETTE, PALETTE_BASE, paletteKey, textOnColor, type PaletteKey } from "@/lib/palette";
import { cn } from "@/lib/utils";

type Props = {
  value: string | null | undefined;
  className?: string;
  disabled?: boolean;
} & (
  | {
      /** Цвет обязателен — кнопки «Без цвета» нет. */
      required: true;
      clearLabel?: never;
      onChange: (color: PaletteKey) => void;
    }
  | {
      required?: false;
      /** Подпись кнопки, которая убирает цвет. */
      clearLabel?: string;
      onChange: (color: PaletteKey | null) => void;
    }
);

const footButton =
  "flex min-h-8 flex-1 items-center justify-center gap-1.5 rounded-md bg-muted px-2 text-sm text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50 max-md:min-h-10";

export function ColorGrid({ value, className, disabled, ...p }: Props) {
  const current = paletteKey(value);
  const [more, setMore] = useState(
    () => PALETTE.findIndex((c) => c.key === current) >= PALETTE_BASE,
  );
  return (
    <div className={cn("w-full space-y-1.5", className)}>
      <div role="group" aria-label="Цвет" className="grid grid-cols-5 gap-1.5">
        {PALETTE.slice(0, more ? undefined : PALETTE_BASE).map((c) => (
          <button
            key={c.key}
            type="button"
            title={c.label}
            aria-label={`Цвет: ${c.label}`}
            aria-pressed={current === c.key}
            disabled={disabled}
            onClick={() => p.onChange(c.key)}
            className={cn(
              "flex h-7 items-center justify-center rounded-md transition-transform hover:scale-105 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-60 disabled:hover:scale-100 motion-reduce:hover:scale-100 max-md:h-9",
              current === c.key && "ring-2 ring-foreground/70 ring-offset-1 ring-offset-popover",
            )}
            style={{ background: c.hex, color: textOnColor(c.hex) }}
          >
            {current === c.key && <Check className="size-4" />}
          </button>
        ))}
      </div>
      {!disabled && (
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            aria-expanded={more}
            onClick={() => setMore(!more)}
            className={cn(footButton, "whitespace-nowrap")}
          >
            <ChevronDown className={cn("size-3.5", more && "rotate-180")} />
            {more ? "Показать меньше" : "Показать больше"}
          </button>
          {!p.required && (
            <button
              type="button"
              disabled={!value}
              onClick={() => p.onChange(null)}
              className={cn(footButton, "whitespace-nowrap")}
            >
              <X className="size-3.5" /> {p.clearLabel ?? "Без цвета"}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
