import { useInfiniteQuery } from "@tanstack/react-query";
import { CircleAlert, CircleCheck, Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDateTime } from "@/lib/format";
import { CALLS_PAGE, loadAgentCalls } from "@/lib/mcp/data";

/**
 * «Журнал»: что агенты делали от имени человека — время, подключение,
 * инструмент, над чем (id и короткие параметры), итог. Хранится 90 дней; текста
 * запросов и ответов в журнале нет.
 */
export function CallsLog() {
  const calls = useInfiniteQuery({
    queryKey: ["mcp", "calls"],
    queryFn: ({ pageParam }) => loadAgentCalls(null, pageParam),
    initialPageParam: null as number | null,
    getNextPageParam: (last) => (last.length === CALLS_PAGE ? last[last.length - 1].id : undefined),
    meta: { errorMessage: "Не удалось загрузить журнал ИИ-агентов" },
  });
  const rows = calls.data?.pages.flat() ?? [];
  return (
    <section className="space-y-3 rounded-xl border bg-background p-4 sm:p-6">
      <div className="space-y-1">
        <h2 className="text-base font-semibold">Журнал</h2>
        <p className="text-sm text-muted-foreground">
          Что агенты делали от вашего имени за последние 90 дней.
        </p>
      </div>
      {calls.isPending ? (
        <div className="space-y-2">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-9 w-full" />
          ))}
        </div>
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">Агенты ещё ничего не делали.</p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {rows.map((r) => (
            <li key={r.id} className="flex items-start gap-2.5 px-3 py-2 text-sm">
              {r.ok ? (
                <CircleCheck
                  aria-label="Выполнено"
                  className="mt-0.5 size-4 shrink-0 text-emerald-600"
                />
              ) : (
                <CircleAlert aria-label="Отказ" className="mt-0.5 size-4 shrink-0 text-amber-600" />
              )}
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className="font-mono text-xs break-all">{r.tool}</span>
                  <span className="text-muted-foreground">{r.connection_name}</span>
                </div>
                {r.subject && (
                  <p className="font-mono text-xs break-all text-muted-foreground">{r.subject}</p>
                )}
                {r.error && <p className="break-words text-muted-foreground">{r.error}</p>}
              </div>
              <time className="shrink-0 text-xs whitespace-nowrap text-muted-foreground">
                {formatDateTime(r.created_at)}
              </time>
            </li>
          ))}
        </ul>
      )}
      {calls.hasNextPage && (
        <Button
          variant="outline"
          size="sm"
          disabled={calls.isFetchingNextPage}
          onClick={() => void calls.fetchNextPage()}
        >
          {calls.isFetchingNextPage && <Loader2 className="animate-spin" />}
          Показать ещё
        </Button>
      )}
    </section>
  );
}
