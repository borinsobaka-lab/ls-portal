import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/** Мерцает болванка целиком, а не каждая плашка: в окне, пока оно едет, это один слой. */
const Bar = ({ className }: { className: string }) => (
  <Skeleton className={cn("animate-none", className)} />
);

/**
 * Болванка карточки задачи — раскладка task-card.tsx: шапка с крошками, на
 * узкой карточке — переключатель «Задача / Комментарии», название, свойства
 * строками, описание; на широкой справа — комментарии. Её же показывает
 * страница задачи (`TaskPageSkeleton`) и окно, пока выезжает.
 */
export function TaskCardSkeleton() {
  return (
    <div
      aria-hidden
      className="@container/card flex h-full min-h-0 animate-pulse flex-col overflow-hidden"
    >
      <div className="flex shrink-0 items-center gap-3 border-b px-4 py-3 max-sm:py-2 sm:px-6">
        <div className="flex h-8 items-center">
          <Bar className="h-4 w-40" />
        </div>
      </div>
      <div className="shrink-0 border-b px-4 py-2 @4xl/card:hidden">
        <Bar className="h-10 w-full rounded-full max-md:h-9" />
      </div>
      <div className="grid min-h-0 flex-1 @4xl/card:grid-cols-[minmax(0,1fr)_minmax(340px,420px)]">
        <div className="@container min-h-0 overflow-hidden px-4 pt-3 sm:px-6">
          <Bar className="h-7 w-2/3" />
          <div className="mt-6 grid gap-x-8 @xl:grid-cols-2">
            {["w-28", "w-36"].map((w) => (
              <div key={w}>
                {[0, 1, 2].map((i) => (
                  <div key={i} className="flex min-h-10 items-center gap-3">
                    <Bar className="h-4 w-28 shrink-0" />
                    <Bar className={cn("h-7", w)} />
                  </div>
                ))}
              </div>
            ))}
          </div>
          {["h-24", "h-16"].map((h) => (
            <div key={h} className="mt-5 space-y-3 border-t pt-5">
              <Bar className="h-5 w-32" />
              <Bar className={cn("w-full", h)} />
            </div>
          ))}
        </div>
        <div className="flex min-h-0 flex-col gap-4 overflow-hidden bg-muted/40 p-4 @max-4xl/card:hidden @4xl/card:border-l">
          <Bar className="h-10 w-full" />
          {[0, 1, 2].map((i) => (
            <div key={i} className="space-y-2">
              <Bar className="h-4 w-40" />
              <Bar className="h-12 w-full" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
