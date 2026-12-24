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
 * Таблица со столбцами, сортировкой по ним и фильтрами — периодичность,
 * состояние, проект, исполнитель, постановщик (решение владельца 2026-12-24);
 * считает браузер: регулярных у человека десятки. Нажатие на свою строку —
 * правка, прочее — в меню строки (правый клик).
 * Окно — recurrence-dialog.tsx; повтор задают и в «Новой задаче» (task-form.tsx).
 */
import { useMemo, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ExternalLink, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { AdminShell } from "@/components/admin-shell";
import { useConfirm } from "@/components/confirm-dialog";
import { RowContextMenu, type RowAction } from "@/components/row-context-menu";
import { TableSkeletonRows } from "@/components/skeletons";
import { TableToolbar, ToolbarReset, ToolbarSearch } from "@/components/table-toolbar";
import { PersonFilter } from "@/components/tasks/person-filter";
import { RecurrenceDialog } from "@/components/tasks/recurrence-dialog";
import { FREQS } from "@/components/tasks/schedule-fields";
import { PersonLine, ProjectTag, TaskStatusChip } from "@/components/tasks/task-bits";
import { TaskLink } from "@/components/tasks/task-link";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useRememberedState } from "@/hooks/use-remembered-state";
import { useTableSort } from "@/hooks/use-table-sort";
import { usePeople } from "@/lib/chats/people";
import { recurrencesQuery, taskAction, taskErrorText, useTaskClock } from "@/lib/tasks/data";
import { formatDeadline, hhmm, recurrenceText } from "@/lib/tasks/logic";
import {
  matchRecurrence,
  recurrenceAssignees,
  recurrenceSort,
  type RecurrenceFilters,
} from "@/lib/tasks/recurrence";
import { openTaskWindow } from "@/lib/tasks/task-window";
import { offsetText } from "@/lib/tasks/templates";
import type { Recurrence } from "@/lib/tasks/types";
import { cn } from "@/lib/utils";

const PAGE = "task-recurring";

const ROLE_TEXT = {
  head: "вы руководитель задачи",
  assignee: "вы исполнитель",
  coassignee: "вы соисполнитель",
  watcher: "вы наблюдатель",
};

const STATES: { value: RecurrenceFilters["state"]; label: string }[] = [
  { value: "all", label: "Все состояния" },
  { value: "on", label: "Включённые" },
  { value: "off", label: "Выключенные" },
];

export function RecurringPage() {
  const qc = useQueryClient();
  const { tz } = useTaskClock();
  const { name } = usePeople();
  const { data = [], isPending } = useQuery(recurrencesQuery);
  const [whose, setWhose] = useRememberedState<RecurrenceFilters["whose"]>(PAGE, "whose", "all");
  const [freq, setFreq] = useRememberedState<RecurrenceFilters["freq"]>(PAGE, "freq", "all");
  const [state, setState] = useRememberedState<RecurrenceFilters["state"]>(PAGE, "state", "all");
  const [project, setProject] = useRememberedState<string>(PAGE, "project", "all");
  const [assignee, setAssignee] = useRememberedState<string>(PAGE, "assignee", "");
  const [creator, setCreator] = useRememberedState<string>(PAGE, "creator", "");
  const [q, setQ] = useState("");
  const projects = useMemo(
    () =>
      [...new Map(data.flatMap((r) => (r.project ? [[r.project.id, r.project]] : []))).values()]
        // Порядок — по названию, как в остальных списках проектов.
        .sort((a, b) => a.title.localeCompare(b.title, "ru")),
    [data],
  );
  const filters: RecurrenceFilters = {
    whose,
    freq,
    state,
    // Запомненного проекта в списке уже нет — фильтр не прячет всё молча.
    project: project === "none" || projects.some((p) => p.id === project) ? project : "all",
    assignee,
    // У своих постановщик — всегда вы: фильтра и столбца нет.
    creator: whose === "mine" ? "" : creator,
  };
  const getters = useMemo(() => recurrenceSort(name), [name]);
  const sort = useTableSort<Recurrence>(getters);
  const rows = sort.apply(data.filter((r) => matchRecurrence(r, filters, q)));
  const mineCount = data.filter((r) => r.mine).length;
  const showCreator = whose !== "mine";
  const columns = showCreator ? 7 : 6;
  const filtered =
    !!q.trim() ||
    filters.freq !== "all" ||
    filters.state !== "all" ||
    filters.project !== "all" ||
    !!filters.assignee ||
    !!filters.creator;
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
  const remove = async (r: Recurrence) => {
    const ok = await confirm({
      title: "Удалить регулярную задачу?",
      description: "Новые задачи по ней больше не появятся. Поставленные останутся.",
      confirmLabel: "Удалить",
    });
    if (ok)
      void taskAction(qc, "task_recurrence_delete", { p_id: r.id }).catch((e) =>
        toast.error(taskErrorText(e)),
      );
  };
  const openLast = (r: Recurrence) => r.last_task && openTaskWindow({ number: r.last_task.number });
  const actionsOf = (r: Recurrence): RowAction[] => [
    ...(r.mine ? [{ label: "Изменить", icon: Pencil, onSelect: () => setEditing(r) }] : []),
    ...(r.last_task
      ? [{ label: "Открыть последнюю", icon: ExternalLink, onSelect: () => void openLast(r) }]
      : []),
    ...(r.mine
      ? [{ label: "Удалить", icon: Trash2, destructive: true, onSelect: () => void remove(r) }]
      : []),
  ];

  return (
    <AdminShell
      title="Регулярные задачи"
      actions={
        <Button onClick={() => setEditing({})}>
          <Plus className="size-4" /> Новая регулярная
        </Button>
      }
    >
      <div className="space-y-3">
        <TableToolbar
          tabs={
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
          }
        >
          <ToolbarSearch value={q} onChange={setQ} placeholder="Название задачи" />
          <Select value={freq} onValueChange={(v) => setFreq(v as RecurrenceFilters["freq"])}>
            <SelectTrigger className="w-56" aria-label="Периодичность">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Любая периодичность</SelectItem>
              {FREQS.map((f) => (
                <SelectItem key={f.value} value={f.value}>
                  {f.title}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={state} onValueChange={(v) => setState(v as RecurrenceFilters["state"])}>
            <SelectTrigger className="w-44" aria-label="Состояние">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {STATES.map((s) => (
                <SelectItem key={s.value} value={s.value}>
                  {s.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {projects.length > 0 && (
            <Select value={filters.project} onValueChange={setProject}>
              <SelectTrigger className="w-44" aria-label="Проект">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Все проекты</SelectItem>
                {projects.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    <ProjectTag project={p} />
                  </SelectItem>
                ))}
                <SelectItem value="none">Без проекта</SelectItem>
              </SelectContent>
            </Select>
          )}
          <PersonFilter
            label="Исполнитель"
            value={assignee || undefined}
            onChange={(id) => setAssignee(id ?? "")}
          />
          {showCreator && (
            <PersonFilter
              label="Постановщик"
              value={creator || undefined}
              onChange={(id) => setCreator(id ?? "")}
            />
          )}
          <ToolbarReset
            active={filtered}
            onReset={() => {
              setQ("");
              setFreq("all");
              setState("all");
              setProject("all");
              setAssignee("");
              setCreator("");
            }}
          />
        </TableToolbar>
        <div className="rounded-lg border bg-background">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="min-w-56" {...sort.head("title")}>
                  Задача
                </TableHead>
                <TableHead className="min-w-52" {...sort.head("rule")}>
                  Периодичность
                </TableHead>
                <TableHead className="w-44" {...sort.head("assignee")}>
                  Исполнитель
                </TableHead>
                {showCreator && (
                  <TableHead className="w-44" {...sort.head("creator")}>
                    Постановщик
                  </TableHead>
                )}
                <TableHead className="w-36" {...sort.head("next")}>
                  Следующая
                </TableHead>
                <TableHead className="w-32" {...sort.head("last")}>
                  Последняя
                </TableHead>
                <TableHead className="w-24" {...sort.head("active")}>
                  Включена
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isPending ? (
                <TableSkeletonRows rows={5} columns={columns} />
              ) : rows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={columns} className="py-12 text-center text-muted-foreground">
                    {data.length === 0
                      ? "Регулярная задача ставится сама по расписанию: «каждый понедельник в 10:00 — отчёт за неделю»."
                      : filtered
                        ? "Под фильтр ничего не подошло."
                        : whose === "others"
                          ? "Другие сотрудники регулярных задач вам не поставили."
                          : "Своих регулярных задач у вас пока нет."}
                  </TableCell>
                </TableRow>
              ) : (
                rows.map((r) => (
                  <RowContextMenu key={r.id} actions={actionsOf(r)}>
                    <TableRow
                      onClick={
                        r.mine
                          ? () => setEditing(r)
                          : r.last_task
                            ? () => void openLast(r)
                            : undefined
                      }
                    >
                      <TableCell>
                        <div
                          className={cn(
                            "font-medium break-words",
                            !r.active && "text-muted-foreground",
                          )}
                        >
                          {r.title}
                        </div>
                        {(r.project || r.my_role) && (
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                            {r.project && <ProjectTag project={r.project} />}
                            {!r.mine && r.my_role && <span>{ROLE_TEXT[r.my_role]}</span>}
                          </div>
                        )}
                        {r.last_error && (
                          <div className="mt-1 flex items-center gap-1.5 text-xs text-destructive">
                            <AlertTriangle className="size-3.5 shrink-0" />
                            Выключена: {taskErrorText(new Error(r.last_error))}
                          </div>
                        )}
                      </TableCell>
                      <TableCell>
                        <div>{recurrenceText(r.rule, r.at_time)}</div>
                        <div className="text-xs text-muted-foreground">
                          {r.task.deadline_days == null
                            ? "без срока"
                            : `срок — ${offsetText(r.task.deadline_days)}`}
                          {r.mode === "skip" && " · невыполненная заменяется новой"}
                        </div>
                      </TableCell>
                      <TableCell>
                        <Assignees recurrence={r} name={name} />
                      </TableCell>
                      {showCreator && (
                        <TableCell>
                          <PersonLine id={r.owner_id} />
                        </TableCell>
                      )}
                      <TableCell>
                        {r.active && r.next_run_at ? (
                          formatDeadline(r.next_run_at, tz)
                        ) : (
                          <Muted>{r.active ? "после выполнения прошлой" : "—"}</Muted>
                        )}
                      </TableCell>
                      <TableCell onClick={(e) => r.last_task && e.stopPropagation()}>
                        {r.last_task ? (
                          <TaskLink number={r.last_task.number} title="Открыть последнюю задачу">
                            <TaskStatusChip status={r.last_task.status} />
                          </TaskLink>
                        ) : (
                          <Muted>—</Muted>
                        )}
                      </TableCell>
                      <TableCell onClick={(e) => e.stopPropagation()}>
                        <Switch
                          checked={r.active}
                          disabled={!r.mine}
                          title={r.mine ? undefined : "Включает и выключает постановщик"}
                          aria-label={`${r.active ? "Выключить" : "Включить"}: ${r.title}`}
                          onCheckedChange={(v) => void save(r, { active: v })}
                        />
                      </TableCell>
                    </TableRow>
                  </RowContextMenu>
                ))
              )}
            </TableBody>
          </Table>
        </div>
        <RecurrenceDialog open={!!editing} initial={editing} onClose={() => setEditing(null)} />
      </div>
      {confirmDialog}
    </AdminShell>
  );
}

const Muted = ({ children }: { children: ReactNode }) => (
  <span className="text-muted-foreground">{children}</span>
);

/** Первый исполнитель строкой, остальные — числом (имена — подсказкой). */
function Assignees({
  recurrence: r,
  name,
}: {
  recurrence: Recurrence;
  name: (id: string) => string;
}) {
  const [first, ...rest] = recurrenceAssignees(r);
  const helpers = r.task.coassignees ?? [];
  return (
    <div className="min-w-0">
      <PersonLine id={first} />
      {rest.length > 0 && (
        <div className="text-xs text-muted-foreground" title={rest.map(name).join(", ")}>
          и ещё {rest.length} · {r.task.mode === "separate" ? "отдельно каждому" : "одна общая"}
        </div>
      )}
      {helpers.length > 0 && (
        <div className="text-xs text-muted-foreground" title={helpers.map(name).join(", ")}>
          {helpers.length === 1
            ? `помогает ${name(helpers[0])}`
            : `соисполнителей: ${helpers.length}`}
        </div>
      )}
    </div>
  );
}
