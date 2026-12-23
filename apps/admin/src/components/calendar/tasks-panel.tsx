/**
 * Мои задачи справа от сетки «Календаря» (решение владельца 2026-12-23): «Без
 * срока» и «Просрочены» с числом на табе; перетащил на сетку — это новый срок.
 * Свёрнута ли панель и какой таб открыт, помнится у каждого
 * (`useRememberedState`). Только с lg и тем, кому открыты «Задачи».
 *
 * Тащит FullCalendar (`Draggable` в calendar-grid.tsx): строки помечены
 * `data-cal-task`. Списки и перенос — `use-calendar-tasks.tsx`.
 */
import { useCallback } from "react";
import { PanelRightClose, PanelRightOpen } from "lucide-react";

import type { TaskBucket, useCalendarTasks } from "@/components/calendar/use-calendar-tasks";
import { DeadlineText, ProjectTag } from "@/components/tasks/task-bits";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useChunkedList } from "@/hooks/use-chunked-list";
import { useRememberedState } from "@/hooks/use-remembered-state";
import { openTaskWindow } from "@/lib/tasks/task-window";
import { cn } from "@/lib/utils";

export function CalendarTasksPanel({
  tasks,
  canDrop,
  dragRef,
}: {
  tasks: ReturnType<typeof useCalendarTasks>;
  /** В виде «Список» сетки нет — перетаскивать некуда. */
  canDrop: boolean;
  /** Узел со строками задач — для Draggable сетки. */
  dragRef: (el: HTMLElement | null) => void;
}) {
  const [open, setOpen] = useRememberedState("calendar", "tasksOpen", true);
  const [tab, setTab] = useRememberedState<string>("calendar", "tasksTab", "none");
  const { none, overdue, tz } = tasks;

  if (!open) {
    return (
      <button
        type="button"
        aria-expanded={false}
        aria-label={`Показать задачи: без срока — ${none.count}, просрочены — ${overdue.count}`}
        title={`Показать задачи: без срока — ${none.count}, просрочены — ${overdue.count}`}
        onClick={() => setOpen(true)}
        className="flex w-11 shrink-0 cursor-pointer flex-col items-center mb-(--fab-clear) gap-3 rounded-lg border bg-background py-3 text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        <PanelRightOpen className="size-5" />
        <span className="flex items-center gap-4 text-sm font-medium whitespace-nowrap [writing-mode:vertical-rl]">
          {!none.loading && <span>Без срока: {none.count}</span>}
          {!overdue.loading && (
            <span className={cn(!overdue.empty && "text-destructive")}>
              Просрочено: {overdue.count}
            </span>
          )}
        </span>
      </button>
    );
  }

  return (
    <aside
      aria-label="Мои задачи без срока и просроченные"
      className="flex w-72 shrink-0 flex-col xl:w-80"
    >
      <div className="flex items-center justify-between rounded-t-lg border border-b-0 bg-background py-2 pr-2 pl-4">
        <h2 className="text-base font-semibold">Задачи</h2>
        <Button
          variant="ghost"
          size="icon"
          className="size-9"
          aria-expanded
          aria-label="Свернуть задачи"
          title="Свернуть"
          onClick={() => setOpen(false)}
        >
          <PanelRightClose className="size-5" />
        </Button>
      </div>
      <Tabs
        value={tab === "overdue" ? "overdue" : "none"}
        onValueChange={setTab}
        className="flex min-h-0 flex-1 flex-col"
      >
        <div className="border-x border-b bg-background px-3 pb-3">
          <TabsList className="flex w-full">
            <TabsTrigger value="none" className="flex-1 gap-1.5 px-2">
              Без срока
              {!none.loading && <Count value={none.count} />}
            </TabsTrigger>
            <TabsTrigger value="overdue" className="flex-1 gap-1.5 px-2">
              Просрочены
              {!overdue.loading && <Count value={overdue.count} late={!overdue.empty} />}
            </TabsTrigger>
          </TabsList>
        </div>
        {/* Список кончается своей рамкой, под кнопками — фон раздела. */}
        <div
          ref={dragRef}
          className="min-h-0 flex-1 overflow-y-auto pb-(--fab-clear) [scrollbar-width:none]"
        >
          <TabsContent
            value="none"
            className="mt-0 rounded-b-lg border border-t-0 bg-background p-3"
          >
            <TaskRows bucket={none} tz={tz} canDrop={canDrop} empty="Задач без срока нет" />
          </TabsContent>
          <TabsContent
            value="overdue"
            className="mt-0 rounded-b-lg border border-t-0 bg-background p-3"
          >
            <TaskRows bucket={overdue} tz={tz} canDrop={canDrop} empty="Просроченных задач нет" />
          </TabsContent>
        </div>
      </Tabs>
    </aside>
  );
}

function Count({ value, late }: { value: string; late?: boolean }) {
  return (
    <span
      className={cn(
        "inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-xs font-medium tabular-nums",
        late ? "bg-destructive text-white" : "bg-current/15",
      )}
    >
      {value}
    </span>
  );
}

function TaskRows({
  bucket,
  tz,
  canDrop,
  empty,
}: {
  bucket: TaskBucket;
  tz: string;
  canDrop: boolean;
  empty: string;
}) {
  const { rows, loading } = bucket;
  const { limit, more, sentinelRef } = useChunkedList({ total: rows.length });
  const open = useCallback((number: number) => openTaskWindow({ number }), []);
  if (loading) {
    return (
      <div className="space-y-2">
        {Array.from({ length: 4 }, (_, i) => (
          <Skeleton key={i} className="h-14" />
        ))}
      </div>
    );
  }
  if (rows.length === 0) {
    return <p className="py-6 text-center text-sm text-muted-foreground">{empty}</p>;
  }
  return (
    <div className="space-y-2">
      {rows.slice(0, limit).map((t) => (
        <div
          key={t.id}
          role="button"
          tabIndex={0}
          data-cal-task={canDrop ? t.number : undefined}
          data-title={t.title}
          title={t.title}
          onClick={() => open(t.number)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              open(t.number);
            }
          }}
          className={cn(
            "rounded-lg border bg-background p-2.5 text-sm shadow-xs outline-none select-none hover:border-foreground/25 focus-visible:ring-2 focus-visible:ring-ring",
            canDrop ? "cursor-grab" : "cursor-pointer",
          )}
        >
          <p className="line-clamp-2 leading-snug font-medium break-words">
            {t.urgent && (
              <span
                title="Срочно"
                aria-label="Срочно"
                className="mr-1.5 inline-flex size-4 items-center justify-center rounded-full bg-destructive align-[-2px] text-[11px] leading-none font-bold text-white"
              >
                !
              </span>
            )}
            {t.title}
          </p>
          {(t.deadline || t.project) && (
            <div className="mt-1.5 flex min-w-0 items-center gap-2.5 text-xs text-muted-foreground">
              {t.deadline && <DeadlineText task={t} tz={tz} className="shrink-0" />}
              {t.project && <ProjectTag project={t.project} />}
            </div>
          )}
        </div>
      ))}
      {more && <div ref={sentinelRef} className="h-px" />}
    </div>
  );
}
