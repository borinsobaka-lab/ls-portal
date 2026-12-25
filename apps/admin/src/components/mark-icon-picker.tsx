/** Поле «Иконка» папки чатов, проекта и шаблона задачи: выбранная иконка и список набора с поиском. */
import { useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";

import { MarkIcon } from "@/components/mark-icon";
import { SearchInput } from "@/components/ui/search-input";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { MARK_DEFAULT_ICON, markIconKey, searchMarkIcons } from "@/lib/mark-icons";
import { cn } from "@/lib/utils";

export function MarkIconPicker({
  value,
  onChange,
  color,
  preview,
}: {
  /** Ключ иконки; null — «Папка». */
  value: string | null;
  onChange: (icon: string | null) => void;
  /** Цвет папки или проекта — иконки сразу показаны в нём. */
  color?: string | null;
  /** Как иконка выглядит на месте — вместо иконки в рамке (шаблон задачи). */
  preview?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const current = markIconKey(value);
  const found = searchMarkIcons(q);
  const style = color ? { color } : undefined;
  return (
    <div className="flex items-center gap-3">
      {preview ?? (
        <span className="flex size-10 shrink-0 items-center justify-center rounded-md border">
          <MarkIcon icon={current} className="size-6" style={style} />
        </span>
      )}
      {/* modal: иначе диалог глушит прокрутку списка колесом. */}
      <Popover
        modal
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setQ("");
        }}
      >
        <PopoverTrigger asChild>
          <Button type="button" variant="outline">
            Выбрать иконку <ChevronDown className="size-4 opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="flex w-84 flex-col gap-2 overflow-hidden p-2">
          <SearchInput value={q} onChange={setQ} placeholder="Поиск: деньги, спорт, дом…" />
          <div
            role="group"
            aria-label="Иконка"
            className="grid max-h-72 min-h-0 grid-cols-7 gap-1 overflow-y-auto p-0.5"
          >
            {found.map((i) => (
              <button
                key={i.key}
                type="button"
                title={i.label}
                aria-label={i.label}
                aria-pressed={current === i.key}
                onClick={() => {
                  onChange(i.key === MARK_DEFAULT_ICON ? null : i.key);
                  setOpen(false);
                  setQ("");
                }}
                className={cn(
                  "flex aspect-square items-center justify-center rounded-md hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                  current === i.key && "bg-muted ring-2 ring-foreground/60",
                )}
              >
                <MarkIcon icon={i.key} className="size-6" style={style} />
              </button>
            ))}
          </div>
          {found.length === 0 && (
            <p className="px-2 pb-2 text-center text-sm text-muted-foreground">
              Такой иконки нет — попробуйте другое слово
            </p>
          )}
        </PopoverContent>
      </Popover>
    </div>
  );
}
