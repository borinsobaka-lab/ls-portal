/** Фильтр задач по человеку — поле, как прочие фильтры; выбранный — с крестиком. */
import { useState } from "react";
import { ChevronDown, X } from "lucide-react";

import { PeoplePicker } from "@/components/people/people-picker";
import { fieldTriggerClass } from "@/components/ui/field-styles";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { usePeople } from "@/lib/chats/people";
import { cn } from "@/lib/utils";

export function PersonFilter({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string | undefined;
  onChange: (id: string | undefined) => void;
}) {
  const [open, setOpen] = useState(false);
  const { name } = usePeople();
  if (value)
    return (
      <span className={cn(fieldTriggerClass, "w-auto cursor-default gap-1 pr-1.5")}>
        <span className="text-muted-foreground">{label}:</span>
        <span className="max-w-40 min-w-0 flex-1 truncate">{name(value)}</span>
        <button
          type="button"
          aria-label={`Сбросить: ${label}`}
          className="rounded p-1 hover:bg-muted"
          onClick={() => onChange(undefined)}
        >
          <X className="size-3.5" />
        </button>
      </span>
    );
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" className={cn(fieldTriggerClass, "w-auto")}>
          <span className="truncate">{label}</span>
          <ChevronDown className="size-4 shrink-0 opacity-50" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(24rem,calc(100vw-2rem))] p-3">
        <PeoplePicker
          single
          selected={[]}
          onToggle={(uid) => {
            setOpen(false);
            onChange(uid);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
