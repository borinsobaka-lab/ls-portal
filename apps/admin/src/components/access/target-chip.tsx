/** Выбранная цель «Кому можно» и «Кому доступен»: отдел, роль или сотрудник. */
import { X } from "lucide-react";

export function TargetChip({ name, onRemove }: { name: string; onRemove?: () => void }) {
  return (
    <span className="inline-flex h-8 max-w-full items-center gap-1 rounded-full border bg-background px-3 text-sm">
      <span className="truncate">{name}</span>
      {onRemove && (
        <button
          type="button"
          aria-label={`Убрать: ${name}`}
          className="tap-area relative -mr-1 rounded-full p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
          onClick={onRemove}
        >
          <X className="size-3.5" />
        </button>
      )}
    </span>
  );
}
