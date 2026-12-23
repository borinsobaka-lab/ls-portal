/** Список «кого упомянуть» (`hooks/use-mention-suggest.ts`); место задаёт поле. */
import type { CSSProperties } from "react";

import { StaffAvatar } from "@/components/employee-photo";
import type { SuggestState } from "@/hooks/use-mention-suggest";
import { cn } from "@/lib/utils";

export function MentionList({
  suggest,
  className,
  style,
}: {
  suggest: NonNullable<SuggestState>;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <div
      role="listbox"
      aria-label="Кого упомянуть"
      data-mention-list
      className={cn("z-50 overflow-y-auto rounded-lg border bg-popover p-1 shadow-lg", className)}
      style={style}
    >
      {suggest.items.map((c, i) => (
        <button
          key={c.id}
          type="button"
          role="option"
          aria-selected={i === suggest.index}
          onMouseDown={(e) => {
            e.preventDefault();
            suggest.command({ id: c.id, label: c.name });
          }}
          className={cn(
            "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm pointer-coarse:py-2",
            i === suggest.index ? "bg-muted" : "hover:bg-muted/60",
          )}
        >
          <StaffAvatar value={c.avatar} name={c.name} className="size-7 text-xs" />
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium">{c.name}</span>
            {c.hint && (
              <span className="block truncate text-xs text-muted-foreground">{c.hint}</span>
            )}
          </span>
        </button>
      ))}
    </div>
  );
}
