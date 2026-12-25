/** Иконка и цвет шаблона задачи в его форме: сейчас выбранное и окно выбора. */
import { useState } from "react";

import { ColorGrid } from "@/components/color-grid";
import { TemplateArt, TemplateIcon, templateTone } from "@/components/tasks/template-icon";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SearchInput } from "@/components/ui/search-input";
import { findTemplateIcons, type TemplateLook } from "@/lib/tasks/template-look";
import { cn } from "@/lib/utils";

export function TemplateLookField({
  value,
  onChange,
}: {
  value: TemplateLook;
  onChange: (look: TemplateLook) => void;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const groups = findTemplateIcons(q);
  return (
    // modal: иначе окно формы не даёт списку иконок крутиться колесом.
    <Popover
      modal
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setQ("");
      }}
    >
      <div className="flex items-center gap-3">
        <TemplateIcon look={value} />
        <PopoverTrigger asChild>
          <Button type="button" variant="outline" size="sm">
            Выбрать иконку и цвет
          </Button>
        </PopoverTrigger>
      </div>
      <PopoverContent align="start" className="flex w-96 flex-col gap-3 overflow-hidden p-3">
        <ColorGrid
          value={value.color}
          onChange={(color) => color && onChange({ ...value, color })}
          clearable={false}
        />
        <SearchInput value={q} onChange={setQ} placeholder="Найти иконку: краски, уборка, касса" />
        <div className="-mr-1 max-h-72 min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
          {groups.map((g) => (
            <div key={g.title} role="group" aria-label={g.title}>
              <p className="mb-1 text-xs text-muted-foreground">{g.title}</p>
              <div className="grid grid-cols-7 gap-1">
                {g.icons.map(([key, label]) => {
                  const on = key === value.icon;
                  return (
                    <button
                      key={key}
                      type="button"
                      title={label}
                      aria-label={label}
                      aria-pressed={on}
                      onClick={() => onChange({ ...value, icon: key })}
                      style={on ? templateTone(value.color) : undefined}
                      className={cn(
                        "flex aspect-square items-center justify-center rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                        on
                          ? "ring-2 ring-current ring-inset"
                          : "text-muted-foreground hover:bg-muted hover:text-foreground",
                      )}
                    >
                      <TemplateArt icon={key} className="size-6" />
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
          {groups.length === 0 && (
            <p className="py-6 text-center text-sm text-muted-foreground">
              Такой иконки нет — попробуйте другое слово
            </p>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
