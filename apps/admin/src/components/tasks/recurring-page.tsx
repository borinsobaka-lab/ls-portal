/**
 * «Регулярные» (TASKS_CHATS_PLAN.md, 4.9): мои регулярные задачи — поля
 * задачи (название, исполнители, чек-листы, срок «через N рабочих дней»,
 * проект — task-draft-fields.tsx) и расписание (каждый день, по рабочим дням, по дням недели, по числу
 * месяца, через N дней после закрытия), время в моём поясе. Задачи не
 * копятся: пока прежняя открыта, следующая ждёт её закрытия или прежняя
 * закрывается как пропущенная. Создаёт сервер (task_tick).
 * В списке — и мои, и те, что поставили мне другие (исполнителем,
 * соисполнителем или наблюдателем): их только смотрят, фильтр — «Все / Мои /
 * Поставили мне» (решение владельца 2026-12-23).
 * Окно — recurrence-dialog.tsx; повтор задают и в «Новой задаче» (task-form.tsx).
 */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { AdminShell } from "@/components/admin-shell";
import { useConfirm } from "@/components/confirm-dialog";
import { TableToolbar, ToolbarSearch } from "@/components/table-toolbar";
import { RecurrenceDialog } from "@/components/tasks/recurrence-dialog";
import { ProjectTag, TaskStatusChip } from "@/components/tasks/task-bits";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useRememberedState } from "@/hooks/use-remembered-state";
import { usePeople } from "@/lib/chats/people";
import { recurrencesQuery, taskAction, taskErrorText, useTaskClock } from "@/lib/tasks/data";
import { formatMoment, hhmm, recurrenceText } from "@/lib/tasks/logic";
import { whoText } from "@/lib/tasks/templates";
import type { Recurrence } from "@/lib/tasks/types";
import { TaskLink } from "@/components/tasks/task-link";

type Whose = "all" | "mine" | "others";

const ROLE_TEXT = {
  head: "вы руководитель задачи",
  assignee: "вы исполнитель",
  coassignee: "вы соисполнитель",
  watcher: "вы наблюдатель",
};

export function RecurringPage() {
  const qc = useQueryClient();
  const { tz } = useTaskClock();
  const { name } = usePeople();
  const { data = [], isPending } = useQuery(recurrencesQuery);
  const [whose, setWhose] = useRememberedState<Whose>("task-recurring", "whose", "all");
  const [q, setQ] = useState("");
  const query = q.trim().toLowerCase();
  const mineCount = data.filter((r) => r.mine).length;
  const rows = data.filter(
    (r) =>
      (whose === "all" || r.mine === (whose === "mine")) &&
      (!query || r.title.toLowerCase().includes(query)),
  );
  const { confirm, confirmDialog } = useConfirm();
  const [editing, setEditing] = useState<Partial<Recurrence> | null>(null);
  const save = (r: Recurrence, patch: Partial<Recurrence>) =>
    taskAction(qc, "task_recurrence_save", {
      p_id: r.id,
      p: {
        rule: r.rule,
        at_time: hhmm(r.at_time),
        mode: r.mode,
        active: r.active,
        ...patch,
      },
    }).catch((e) => toast.error(taskErrorText(e)));

  return (
    <AdminShell
      title="Регулярные задачи"
      actions={
        <Button onClick={() => setEditing({})}>
          <Plus className="size-4" /> Новая регулярная
        </Button>
      }
    >
      <div className="space-y-4">
        <TableToolbar>
          <ToolbarSearch value={q} onChange={setQ} placeholder="Название задачи" />
          <SegmentedControl
            aria-label="Чьи регулярные задачи"
            value={whose}
            onChange={setWhose}
            options={[
              { value: "all", label: `Все (${data.length})` },
              { value: "mine", label: `Мои (${mineCount})` },
              { value: "others", label: `Поставили мне (${data.length - mineCount})` },
            ]}
          />
        </TableToolbar>
        {isPending ? (
          <Skeleton className="h-40 w-full" />
        ) : data.length === 0 ? (
          <p className="rounded-lg border border-dashed bg-background px-4 py-10 text-center text-sm text-muted-foreground">
            Регулярная задача ставится сама по расписанию: «каждый понедельник в 10:00 — отчёт за
            неделю».
          </p>
        ) : rows.length === 0 ? (
          <p className="rounded-lg border border-dashed bg-background px-4 py-10 text-center text-sm text-muted-foreground">
            {query
              ? "Ничего не нашлось"
              : whose === "others"
                ? "Другие сотрудники регулярных задач вам не поставили"
                : "Своих регулярных задач у вас пока нет"}
          </p>
        ) : (
          <div className="divide-y rounded-lg border bg-background">
            {rows.map((r) => (
              <div key={r.id} className="flex flex-wrap items-start gap-3 px-4 py-3">
                {r.mine && (
                  <Switch
                    checked={r.active}
                    aria-label={r.active ? "Выключить" : "Включить"}
                    onCheckedChange={(v) => void save(r, { active: v })}
                  />
                )}
                <div className="min-w-0 flex-1 basis-60">
                  <div className="flex flex-wrap items-center gap-2 font-medium">
                    {r.title}
                    {r.project && (
                      <ProjectTag
                        project={r.project}
                        className="text-sm font-normal text-muted-foreground"
                      />
                    )}
                  </div>
                  <div className="text-sm text-muted-foreground">
                    {recurrenceText(r.rule, r.at_time)}
                    {r.mode === "skip" ? " · невыполненная прошлая заменяется новой" : ""}
                  </div>
                  <div className="text-sm text-muted-foreground">
                    {whoText(
                      r.task,
                      name,
                      r.mine ? "Исполнитель — вы" : `Исполнитель: ${name(r.owner_id)}`,
                    )}
                  </div>
                  {!r.mine && (
                    <div className="text-sm text-muted-foreground">
                      Постановщик: {name(r.owner_id)}
                      {r.my_role ? ` · ${ROLE_TEXT[r.my_role]}` : ""}
                    </div>
                  )}
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                    {r.active && r.next_run_at && (
                      <span>Следующая: {formatMoment(r.next_run_at, tz)}</span>
                    )}
                    {r.active && !r.next_run_at && (
                      <span>Следующая — после выполнения прошлой</span>
                    )}
                    {r.last_task && (
                      <span className="inline-flex items-center gap-1.5">
                        Последняя:
                        <TaskLink number={r.last_task.number} className="underline">
                          открыть
                        </TaskLink>
                        <TaskStatusChip status={r.last_task.status} />
                      </span>
                    )}
                  </div>
                  {r.last_error && (
                    <div className="mt-1 flex items-center gap-1.5 text-xs text-destructive">
                      <AlertTriangle className="size-3.5" />
                      Выключена: {taskErrorText(new Error(r.last_error))}
                    </div>
                  )}
                </div>
                {r.mine && (
                  <div className="ml-auto flex items-center gap-1">
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label="Изменить"
                      onClick={() => setEditing(r)}
                    >
                      <Pencil className="size-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label="Удалить"
                      onClick={async () => {
                        const ok = await confirm({
                          title: "Удалить регулярную задачу?",
                          description:
                            "Новые задачи по ней больше не появятся. Поставленные останутся.",
                          confirmLabel: "Удалить",
                        });
                        if (ok)
                          void taskAction(qc, "task_recurrence_delete", { p_id: r.id }).catch((e) =>
                            toast.error(taskErrorText(e)),
                          );
                      }}
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
        <RecurrenceDialog open={!!editing} initial={editing} onClose={() => setEditing(null)} />
      </div>
      {confirmDialog}
    </AdminShell>
  );
}
