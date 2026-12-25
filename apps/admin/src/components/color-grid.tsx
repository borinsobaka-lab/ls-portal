/** Выбор цвета из общей палитры меток (`lib/palette.ts`): этап доски, папка чатов, шаблон задачи. */
import { Check, X } from "lucide-react";

import { PALETTE, type PaletteKey } from "@/lib/palette";
import { cn } from "@/lib/utils";

export function ColorGrid({
  value,
  onChange,
  className,
  clearable = true,
}: {
  value: string | null;
  onChange: (color: PaletteKey | null) => void;
  className?: string;
  /** «Без цвета» — там, где цвет необязателен. */
  clearable?: boolean;
}) {
  return (
    <div className={cn("space-y-1.5", className)}>
      <div role="group" aria-label="Цвет" className="grid grid-cols-5 gap-1.5">
        {PALETTE.map((c) => (
          <button
            key={c.key}
            type="button"
            title={c.label}
            aria-label={`Цвет: ${c.label}`}
            aria-pressed={value === c.key}
            onClick={() => onChange(c.key)}
            className={cn(
              "flex h-7 items-center justify-center rounded-md text-white transition-transform hover:scale-105 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:h-9",
              value === c.key && "ring-2 ring-foreground/70 ring-offset-1 ring-offset-popover",
            )}
            style={{ background: c.hex }}
          >
            {value === c.key && <Check className="size-4" />}
          </button>
        ))}
      </div>
      {clearable && (
        <button
          type="button"
          disabled={!value}
          onClick={() => onChange(null)}
          className="flex h-8 w-full items-center justify-center gap-1.5 rounded-md bg-muted text-sm text-muted-foreground hover:text-foreground disabled:opacity-50"
        >
          <X className="size-3.5" /> Без цвета
        </button>
      )}
    </div>
  );
}
