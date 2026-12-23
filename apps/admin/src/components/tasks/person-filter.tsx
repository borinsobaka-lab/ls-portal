/** Фильтр задач по человеку: кнопка с выбором, выбранный — плашкой с крестиком. */
import { useState } from "react";
import { X } from "lucide-react";

import { PeoplePicker } from "@/components/people/people-picker";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { usePeople } from "@/lib/chats/people";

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
      <span className="inline-flex h-10 items-center gap-1 rounded-md border border-input bg-field pr-1 pl-3 text-sm">
        <span className="text-muted-foreground">{label}:</span>
        <span className="max-w-40 truncate">{name(value)}</span>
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
        <Button variant="outline" className="h-10">
          {label}
        </Button>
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
