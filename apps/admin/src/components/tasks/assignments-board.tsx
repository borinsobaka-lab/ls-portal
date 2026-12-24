/**
 * «Мои поручения» (решение владельца 2026-12-18): доска задач, которые я
 * поставил другим. Колонки — по статусу задачи, не по личным этапам
 * исполнителя: «Новые → В работе → На проверке → Готово» (копятся все
 * завершённые, догружаются при прокрутке) и свёрнутая «Отложены»; отменённые не показываются. Двигать можно
 * только «На проверке»: в «Готово» — принять, в «В работе» — вернуть на
 * доработку (с обязательным комментарием); остальные колонки меняет
 * исполнитель. Задача «отдельно каждому» — одной карточкой «сдали N из M»,
 * внутри — кто сдал и кто нет. «По исполнителям» — дорожки по людям (там
 * задачи «отдельно каждому» — у каждого своя). Данные — `task_list` с ролью
 * `assigned`, до 500 задач, как доски проектов.
 */
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Check, ChevronRight, Plus, Undo2, Users } from "lucide-react";
import { toast } from "sonner";

import { AdminShell } from "@/components/admin-shell";
import { TableToolbar, ToolbarReset } from "@/components/table-toolbar";
import {
  BoardColumn,
  BoardScroller,
  BoardTaskCard,
  type CardMenu,
} from "@/components/tasks/board-kit";
import { NewCommentsBadge, PersonLine, TaskStatusChip } from "@/components/tasks/task-bits";
import { AskTextDialog, type Ask } from "@/components/tasks/task-card-parts";
import { TaskModal } from "@/components/tasks/task-card";
import { taskFilterItems, useTaskFilterRefs } from "@/components/tasks/task-filters";
import { NewTaskDialog } from "@/components/tasks/task-form";
import { BoardLimitNote } from "@/components/tasks/task-table";
import { Button } from "@/components/ui/button";
import { FieldHint } from "@/components/ui/field-hint";
import { InfoNote } from "@/components/ui/form-field";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { CountBadge } from "@/components/ui/status-chip";
import { DONE_COLOR, DONE_TITLE, INBOX_COLOR, sortBoardTasks } from "@/lib/tasks/board";
import {
  BOARD_PAGES,
  setTaskStatus,
  taskErrorText,
  useTaskClock,
  useDoneTasks,
  useTaskList,
} from "@/lib/tasks/data";
import { usePeople } from "@/lib/chats/people";
import {
  assigneeOf,
  cleanFilters,
  formatDeadline,
  freshComments,
  groupTasks,
  hasExtraFilters,
  isOverdue,
  rememberedTaskFilters,
} from "@/lib/tasks/logic";
import { parseTaskFilters } from "@/lib/tasks/search";
import { minuteNow, useDropHighlight, useStableCallback } from "@/lib/tasks/stable";
import type { TaskFilters, TaskRow, TaskStatus } from "@/lib/tasks/types";
import { readFilters, writeFilters } from "@/lib/remembered-filters";
import { cn } from "@/lib/utils";

const FILTERS_KEY = "task-assigned";
type Col = "new" | "in_progress" | "review" | "done" | "deferred";
type ColumnDef = { key: Col; title: string; empty: string; tip: string; color?: string };
const COLUMNS: ColumnDef[] = [
  {
    key: "new",
    title: "Новые",
    empty: "Исполнитель ещё не взялся",
    color: INBOX_COLOR,
    tip: "Вы поставили задачу, но исполнитель её ещё не начал. Начнёт — задача сама перейдёт «В работе».",
  },
  {
    key: "in_progress",
    title: "В работе",
    empty: "Сюда — вернуть на доработку",
    tip: "Исполнитель начал задачу. Перенесите сюда карточку из «На проверке», чтобы вернуть её на доработку с комментарием.",
  },
  {
    key: "review",
    title: "На проверке",
    empty: "Ждут вашего решения",
    tip: "Исполнитель сдал задачу и ждёт вас. Перенесите её в «Готово», чтобы принять, или в «В работе», чтобы вернуть. Сюда попадают только задачи с «Требует проверки».",
  },
  {
    key: "done",
    title: DONE_TITLE,
    empty: "Завершённые задачи",
    color: DONE_COLOR,
    tip: "Завершённые задачи. Без проверки задача попадает сюда, как только исполнитель её завершил, с проверкой — когда вы её приняли.",
  },
];
const DEFERRED: ColumnDef = {
  key: "deferred",
  title: "Отложены",
  empty: "Отложенных нет",
  tip: "Задачи, которые отложили: сейчас ими никто не занимается. Исполнитель начнёт задачу — она вернётся «В работе».",
};
const REVIEW_HINT = "Двигать можно задачи «На проверке»: остальное меняет исполнитель";

/** Карточка доски: задача или задача «отдельно каждому» целиком. */
type Item = { kind: "task"; task: TaskRow } | { kind: "batch"; id: string; tasks: TaskRow[] };

function batchColumn(tasks: TaskRow[]): Col | null {
  const b = tasks[0].batch;
  const has = (s: TaskStatus) => tasks.some((t) => t.status === s);
  if (has("review")) return "review";
  if (b && b.total - b.done - b.cancelled === 0) return b.done > 0 ? "done" : null;
  if (has("in_progress")) return "in_progress";
  if (has("new")) return "new";
  if (has("deferred")) return "deferred";
  return has("done") ? "done" : null;
}
const taskColumn = (t: TaskRow): Col | null => (t.status === "cancelled" ? null : t.status);

/** Задачи «отдельно каждому» — одной карточкой (как в списке, вкладка «Поручил»). */
function toItems(rows: TaskRow[], batches: boolean): Item[] {
  if (!batches) return rows.map((task) => ({ kind: "task", task }));
  const count = new Map<string, number>();
  for (const r of rows) if (r.batch_id) count.set(r.batch_id, (count.get(r.batch_id) ?? 0) + 1);
  const items: Item[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    if (r.batch_id && (count.get(r.batch_id) ?? 0) > 1) {
      if (seen.has(r.batch_id)) continue;
      seen.add(r.batch_id);
      items.push({
        kind: "batch",
        id: r.batch_id,
        tasks: rows.filter((x) => x.batch_id === r.batch_id),
      });
    } else items.push({ kind: "task", task: r });
  }
  return items;
}

function columnsOf(items: Item[]): Record<Col, Item[]> {
  const out: Record<Col, Item[]> = { new: [], in_progress: [], review: [], done: [], deferred: [] };
  for (const it of items) {
    const col = it.kind === "task" ? taskColumn(it.task) : batchColumn(it.tasks);
    if (col) out[col].push(it);
  }
  const lead = (it: Item) => (it.kind === "task" ? it.task : it.tasks[0]);
  for (const k of ["new", "in_progress", "review", "deferred"] as const) {
    const order = sortBoardTasks(out[k].map(lead), "deadline").map((t) => t.id);
    out[k].sort((a, b) => order.indexOf(lead(a).id) - order.indexOf(lead(b).id));
  }
  return out;
}

export function AssignmentsBoard({
  task,
  onTask,
}: {
  task: number | undefined;
  onTask: (n: number | undefined) => void;
}) {
  const [filters, setFilters] = useState<TaskFilters>(() =>
    parseTaskFilters(readFilters(FILTERS_KEY) ?? {}),
  );
  useEffect(() => {
    writeFilters(FILTERS_KEY, rememberedTaskFilters(filters));
  }, [filters]);
  const shown = useMemo(
    () =>
      cleanFilters({
        assignee: filters.assignee,
        project: filters.project,
        deadline: filters.deadline,
        dfrom: filters.dfrom,
        dto: filters.dto,
        tag: filters.tag,
        group: filters.group === "assignee" ? "assignee" : undefined,
      }),
    [filters],
  );
  const patch = (p: Partial<TaskFilters>) => setFilters((f) => cleanFilters({ ...f, ...p }));
  const refs = useTaskFilterRefs();
  const { tz } = useTaskClock();
  const { name } = usePeople();
  const { group: _g, ...query } = shown;
  void _g;
  const { data, isPending } = useTaskList({ ...query, role: "assigned" }, BOARD_PAGES);
  const done = useDoneTasks({ ...query, role: "assigned" });
  const rows = useMemo(() => {
    const byId = new Map<string, TaskRow>();
    for (const r of data?.rows ?? []) byId.set(r.id, r);
    for (const r of done.rows) if (!byId.has(r.id)) byId.set(r.id, r);
    return [...byId.values()];
  }, [data, done.rows]);
  const more = { hasMore: done.hasMore, onLoadMore: done.loadMore };
  const lanes = shown.group === "assignee";
  const [creating, setCreating] = useState(false);
  const minute = minuteNow();
  const groups = useMemo(
    () => (lanes ? groupTasks(rows, "assignee", { now: new Date(minute), tz, name }) : []),
    [lanes, rows, tz, name, minute],
  );
  const filtered = hasExtraFilters(shown);

  return (
    <AdminShell
      title="Мои поручения"
      actions={
        <Button onClick={() => setCreating(true)}>
          <Plus className="size-4" /> Новая задача
        </Button>
      }
    >
      <div className="space-y-3">
        <InfoNote variant="help">
          Задачи, которые вы поставили другим. Перенесите задачу из «На проверке» в «{DONE_TITLE}» —
          примете её, в «В работе» — вернёте на доработку с комментарием. Остальное двигает
          исполнитель.
        </InfoNote>
        <TableToolbar>
          {taskFilterItems({
            filters: shown,
            set: patch,
            refs,
            id: "assigned",
            show: ["assignee", "project", "deadline", "tag", "group"],
            groups: ["assignee"],
            board: true,
          })}
          <ToolbarReset
            active={filtered}
            onReset={() => setFilters(cleanFilters({ group: filters.group }))}
          />
        </TableToolbar>
        {!lanes || isPending ? (
          <Lane rows={rows} batches more={more} isPending={isPending} tz={tz} onOpen={onTask} />
        ) : groups.length === 0 ? (
          <p className="rounded-lg border bg-background py-12 text-center text-muted-foreground">
            {filtered ? "Под фильтр ничего не подошло." : "Вы пока никому не ставили задач."}
          </p>
        ) : (
          groups.map((g) => (
            <section key={g.key} className="space-y-2">
              <h3 className="flex items-center gap-2 text-sm font-semibold">
                {g.userId ? <PersonLine id={g.userId} size="xs" /> : g.title}
                <CountBadge count={g.rows.length} tone="quiet" />
              </h3>
              <Lane
                rows={g.rows}
                batches={false}
                more={more}
                compact
                isPending={false}
                tz={tz}
                onOpen={onTask}
              />
            </section>
          ))
        )}
        {data?.hasMore && <BoardLimitNote shown={rows.length} />}
      </div>
      <TaskModal number={task} onClose={() => onTask(undefined)} />
      <NewTaskDialog
        open={creating}
        onClose={() => setCreating(false)}
        onCreated={() => undefined}
      />
    </AdminShell>
  );
}

/** Ряд колонок: вся доска или дорожка одного исполнителя. */
function Lane({
  rows,
  batches,
  more,
  compact,
  isPending,
  tz,
  onOpen,
}: {
  rows: TaskRow[];
  batches: boolean;
  /** Догрузка завершённых — колонке «Готово». */
  more: { hasMore: boolean; onLoadMore: () => void };
  compact?: boolean;
  isPending: boolean;
  tz: string;
  onOpen: (n: number) => void;
}) {
  const qc = useQueryClient();
  const dragRef = useRef<TaskRow | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [openBatch, setOpenBatch] = useState<string | null>(null);
  const [deferredOpen, setDeferredOpen] = useState(false);
  const cols = useMemo(() => columnsOf(toItems(rows, batches)), [rows, batches]);
  const fail = (e: unknown) => toast.error(taskErrorText(e));

  const accept = (t: TaskRow) => void setTaskStatus(qc, t, "accept").catch(fail);
  const giveBack = (t: TaskRow) =>
    setAsk({
      title: "Вернуть на доработку",
      description: "Исполнитель получит уведомление с вашим комментарием.",
      label: "Что исправить",
      required: true,
      confirm: "Вернуть",
      run: (text) =>
        setTaskStatus(qc, t, "return", text).then(
          () => undefined,
          (e: unknown) => {
            fail(e);
            throw e;
          },
        ),
    });
  const move = (t: TaskRow, to: string) => {
    if (t.status !== "review") {
      if (to !== t.status) toast.info(REVIEW_HINT);
      return;
    }
    if (to === "done") accept(t);
    else if (to === "in_progress") giveBack(t);
    else if (to !== "review")
      toast.info("Из «На проверке» — в «Готово» (принять) или в «В работе» (вернуть)");
  };
  const onMove = useStableCallback(move);
  const open = useStableCallback(onOpen);
  const menuFor = useStableCallback(
    (t: TaskRow): CardMenu =>
      t.status === "review"
        ? {
            extra: [
              { label: "Принять", icon: Check, run: () => accept(t) },
              { label: "Вернуть на доработку", icon: Undo2, run: () => giveBack(t) },
            ],
          }
        : {},
  );
  const batch = openBatch
    ? (Object.values(cols)
        .flat()
        .find((it) => it.kind === "batch" && it.id === openBatch) as
        | Extract<Item, { kind: "batch" }>
        | undefined)
    : undefined;

  return (
    <>
      <BoardScroller>
        {COLUMNS.map((c) => (
          <StatusColumn
            key={c.key}
            col={c}
            more={c.key === "done" ? more : undefined}
            items={cols[c.key]}
            compact={compact}
            isPending={isPending}
            tz={tz}
            dragRef={dragRef}
            onOpen={open}
            onOpenBatch={setOpenBatch}
            onMove={onMove}
            menuFor={menuFor}
          />
        ))}
        {deferredOpen ? (
          <StatusColumn
            col={DEFERRED}
            items={cols.deferred}
            compact={compact}
            isPending={isPending}
            tz={tz}
            dragRef={dragRef}
            onOpen={open}
            onOpenBatch={setOpenBatch}
            onMove={onMove}
            menuFor={menuFor}
            onCollapse={() => setDeferredOpen(false)}
          />
        ) : (
          <div className="flex w-11 shrink-0 flex-col items-center gap-2 self-start rounded-xl border bg-muted pb-3 text-sm text-muted-foreground">
            <button
              type="button"
              onClick={() => setDeferredOpen(true)}
              className="flex w-full flex-col items-center gap-2 pt-3 hover:text-foreground"
              title="Показать отложенные"
            >
              <ChevronRight className="size-4" />
              <span className="[writing-mode:vertical-rl]">{DEFERRED.title}</span>
              <CountBadge count={cols.deferred.length} tone="quiet" />
            </button>
            <FieldHint>{DEFERRED.tip}</FieldHint>
          </div>
        )}
      </BoardScroller>
      <BatchDialog
        tasks={batch?.tasks}
        onClose={() => setOpenBatch(null)}
        onOpen={(n) => {
          setOpenBatch(null);
          onOpen(n);
        }}
        onAccept={accept}
        onReturn={(t) => {
          setOpenBatch(null);
          giveBack(t);
        }}
      />
      <AskTextDialog ask={ask} onClose={() => setAsk(null)} />
    </>
  );
}

const StatusColumn = memo(function StatusColumn({
  col,
  items,
  compact,
  isPending,
  tz,
  dragRef,
  onOpen,
  onOpenBatch,
  onMove,
  menuFor,
  onCollapse,
  more,
}: {
  col: ColumnDef;
  more?: { hasMore: boolean; onLoadMore: () => void };
  items: Item[];
  compact?: boolean;
  isPending: boolean;
  tz: string;
  dragRef: React.RefObject<TaskRow | null>;
  onOpen: (n: number) => void;
  onOpenBatch: (id: string) => void;
  onMove: (t: TaskRow, to: string) => void;
  menuFor: (t: TaskRow) => CardMenu;
  onCollapse?: () => void;
}) {
  const [over, setOver] = useDropHighlight();
  const target = col.key === "done" || col.key === "in_progress";
  const startDrag = useStableCallback((t: TaskRow) => {
    dragRef.current = t;
  });
  const endDrag = useStableCallback(() => {
    dragRef.current = null;
  });
  const touchDrop = useStableCallback((t: TaskRow, key: string) => onMove(t, key));
  return (
    <BoardColumn
      title={col.title}
      tip={col.tip}
      color={col.color}
      count={items.length}
      over={over}
      compact={compact}
      isPending={isPending}
      dropKey={target ? col.key : undefined}
      empty={col.empty}
      hasMore={more?.hasMore}
      onLoadMore={more?.onLoadMore}
      actions={onCollapse ? [{ label: "Свернуть", run: onCollapse }] : undefined}
      onDragOver={(e) => {
        if (!target || dragRef.current?.status !== "review") return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const t = dragRef.current;
        dragRef.current = null;
        if (t) onMove(t, col.key);
      }}
    >
      {items.map((it) =>
        it.kind === "task" ? (
          <BoardTaskCard
            key={it.task.id}
            task={it.task}
            tz={tz}
            // Двигает постановщик только сданное на проверку.
            draggable={it.task.status === "review"}
            onOpen={onOpen}
            onDragStart={startDrag}
            onDragEnd={endDrag}
            onTouchDrop={touchDrop}
            menuFor={menuFor}
          />
        ) : (
          <BatchCard key={it.id} tasks={it.tasks} tz={tz} onOpen={() => onOpenBatch(it.id)} />
        ),
      )}
    </BoardColumn>
  );
});

/** Карточка задачи «отдельно каждому»: сколько сдали. */
function BatchCard({ tasks, tz, onOpen }: { tasks: TaskRow[]; tz: string; onOpen: () => void }) {
  const first = tasks[0];
  const b = first.batch;
  const total = b?.total ?? tasks.length;
  const done = b?.done ?? tasks.filter((t) => t.status === "done").length;
  const review = tasks.filter((t) => t.status === "review").length;
  const overdue = tasks.some((t) => isOverdue(t));
  return (
    <button
      type="button"
      onClick={onOpen}
      className="w-full space-y-1.5 rounded-lg border bg-background p-2.5 text-left text-sm shadow-xs hover:border-chat-accent"
    >
      <p className="line-clamp-2 font-medium">{first.title}</p>
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Users className="size-3.5" />
        Отдельно каждому · сдали {done} из {total}
        {review > 0 && `, на проверке ${review}`}
      </p>
      <NewCommentsBadge count={tasks.reduce((n, t) => n + freshComments(t), 0)} />
      {first.deadline && (
        <p className={cn("text-xs", overdue ? "text-destructive" : "text-muted-foreground")}>
          {formatDeadline(first.deadline, tz)}
        </p>
      )}
    </button>
  );
}

/** Внутри задачи «отдельно каждому»: кто сдал, кто нет. */
function BatchDialog({
  tasks,
  onClose,
  onOpen,
  onAccept,
  onReturn,
}: {
  tasks: TaskRow[] | undefined;
  onClose: () => void;
  onOpen: (n: number) => void;
  onAccept: (t: TaskRow) => void;
  onReturn: (t: TaskRow) => void;
}) {
  const order: Record<TaskStatus, number> = {
    review: 0,
    in_progress: 1,
    new: 2,
    deferred: 3,
    done: 4,
    cancelled: 5,
  };
  const { person } = usePeople();
  const { tz } = useTaskClock();
  // Сначала — что ждёт вас (на проверке), затем просроченные, потом остальные.
  const rank = (t: TaskRow) => order[t.status] * 2 - (isOverdue(t) ? 1 : 0);
  const list = [...(tasks ?? [])].sort((a, b) => rank(a) - rank(b));
  const b = tasks?.[0]?.batch;
  const lateCount = list.filter((t) => isOverdue(t)).length;
  return (
    <Dialog open={!!tasks} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{tasks?.[0]?.title}</DialogTitle>
          <DialogDescription>
            Отдельно каждому · сдали {b?.done ?? 0} из {b?.total ?? list.length}
            {b &&
              b.total > list.length &&
              ` (здесь — ${list.length}: остальные завершённые появятся, если пролистать «Готово»)`}
            {lateCount > 0 && ` · просрочили: ${lateCount}`}
          </DialogDescription>
        </DialogHeader>
        <ul className="max-h-[60vh] divide-y overflow-y-auto">
          {list.map((t) => {
            const who = assigneeOf(t);
            const cities = (who && person(who)?.cities) || [];
            const late = isOverdue(t);
            return (
              <li key={t.id} className="flex flex-wrap items-center gap-2 px-6 py-2">
                <button
                  type="button"
                  className="min-w-0 flex-1 text-left hover:underline"
                  title="Открыть задачу этого исполнителя"
                  onClick={() => onOpen(t.number)}
                >
                  <PersonLine id={who} size="sm" />
                  {(cities.length > 0 && cities.length <= 2) || late ? (
                    <span className="mt-0.5 block truncate pl-9 text-xs text-muted-foreground">
                      {cities.length > 0 && cities.length <= 2 ? cities.join(", ") : ""}
                      {late && (
                        <span className="font-medium text-destructive">
                          {cities.length > 0 && cities.length <= 2 ? " · " : ""}
                          Просрочена{t.deadline ? `: ${formatDeadline(t.deadline, tz)}` : ""}
                        </span>
                      )}
                    </span>
                  ) : null}
                </button>
                <TaskStatusChip status={t.status} />
                {t.status === "review" && (
                  <span className="flex gap-1">
                    <Button size="sm" onClick={() => onAccept(t)}>
                      Принять
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => onReturn(t)}>
                      Вернуть
                    </Button>
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
