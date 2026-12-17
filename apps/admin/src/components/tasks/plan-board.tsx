/**
 * «Мой план» (TASKS_CHATS_PLAN.md, этап 2, бриф 1.32; доска — по правилам
 * всех досок, решение владельца 2026-12-17): личная канбан-доска задач.
 * Первый этап — «Входящие» (новые задачи, где я исполнитель или
 * соисполнитель, и добавленные мной, пока я их никуда не перенёс), дальше —
 * свои этапы (по умолчанию «В планах нужно сделать», «Запланировано»,
 * «В процессе»: переименовать, сдвинуть, отсортировать, удалить, добавить),
 * последний — «Готово»: туда переносом задача завершается, завершённые
 * копятся там. Карточки перетаскиваются между этапами и внутри этапа; на
 * телефоне — «Переместить в этап» долгим нажатием на карточку. Общие части
 * досок — `board-kit.tsx`. Схема — db/migrations/2026-11-08_zzzzzzz_task_plan.sql,
 * 2026-12-17_zzzzzzzzz_task_boards.sql.
 */
import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2, Plus, Search, X } from "lucide-react";
import { toast } from "sonner";

import { AdminShell } from "@/components/admin-shell";
import { TableToolbar } from "@/components/table-toolbar";
import { useConfirm } from "@/components/confirm-dialog";
import {
  AddStageTile,
  BoardColumn,
  BoardTaskCard,
  type CardMenu,
} from "@/components/tasks/board-kit";
import { TaskCard } from "@/components/tasks/task-card";
import { NewTaskDialog } from "@/components/tasks/task-form";
import { DeadlineText } from "@/components/tasks/task-bits";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { SearchInput } from "@/components/ui/search-input";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { useRememberedState } from "@/hooks/use-remembered-state";
import {
  DONE_TITLE,
  INBOX_TITLE,
  sortBoardTasks,
  stageActions,
  type StageSort,
} from "@/lib/tasks/board";
import {
  placePlanCards,
  planAction,
  setTaskStatus,
  taskErrorText,
  useTaskClock,
  useTaskList,
  useTaskPlan,
} from "@/lib/tasks/data";
import { planColumnCards, planMoveOrder, taskPerms } from "@/lib/tasks/logic";
import { useStableCallback } from "@/lib/tasks/stable";
import type { PlanCard, TaskRow } from "@/lib/tasks/types";

const INBOX = "inbox";
const DONE = "done";
const MAX_COLUMNS = 10;

type Lane = { key: string; title: string; column: string | null; cards: PlanCard[] };
type Drop = { lane: string; before: string | null };

export function PlanBoard({
  task,
  onTask,
}: {
  task: number | undefined;
  onTask: (n: number | undefined) => void;
}) {
  const qc = useQueryClient();
  const { tz } = useTaskClock();
  const { data, isPending } = useTaskPlan();
  const { confirm, confirmDialog } = useConfirm();
  const [creating, setCreating] = useState(false);
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [drag, setDrag] = useState<string | null>(null);
  const [drop, setDrop] = useState<Drop | null>(null);
  const [doneSort, setDoneSort] = useRememberedState<StageSort>(
    "tasks-plan",
    "doneSort",
    "created",
  );
  const columns = useMemo(() => data?.columns ?? [], [data]);
  const cards = useMemo(() => data?.cards ?? [], [data]);
  /** Открытые задачи: у них место на доске; завершённые — в «Готово». */
  const open = useMemo(() => cards.filter((c) => c.task.status !== "done"), [cards]);
  const lanes = useMemo((): Lane[] => {
    const done = cards.filter((c) => c.task.status === "done");
    const byTask = new Map(done.map((c) => [c.task.id, c]));
    return [
      { key: INBOX, title: INBOX_TITLE, column: null, cards: planColumnCards(open, null) },
      ...columns.map((c) => ({
        key: c.id,
        title: c.title,
        column: c.id,
        cards: planColumnCards(open, c.id),
      })),
      {
        key: DONE,
        title: DONE_TITLE,
        column: null,
        cards: sortBoardTasks(
          done.map((c) => c.task),
          doneSort,
        ).map((t) => byTask.get(t.id)!),
      },
    ];
  }, [cards, open, columns, doneSort]);
  const laneOf = useMemo(() => {
    const m = new Map<string, string>();
    for (const l of lanes) for (const c of l.cards) m.set(c.task.id, l.key);
    return m;
  }, [lanes]);
  const added = useMemo(() => new Set(cards.filter((c) => c.added).map((c) => c.task.id)), [cards]);

  const fail = (e: unknown) => toast.error(taskErrorText(e));
  const run = (p: Promise<unknown>) => void p.catch(fail);

  const moveTo = async (t: TaskRow, laneKey: string, before: string | null) => {
    if (laneKey === DONE) {
      if (t.status === "done") return;
      if (!taskPerms(t).actions.some((a) => a.action === "complete")) {
        toast.info("Завершить эту задачу может её исполнитель или постановщик");
        return;
      }
      try {
        await setTaskStatus(qc, t, "complete");
      } catch (e) {
        fail(e);
      }
      return;
    }
    const lane = lanes.find((l) => l.key === laneKey);
    if (!lane) return;
    run(placePlanCards(qc, lane.column, planMoveOrder(open, t.id, lane.column, before)));
  };

  // Постоянные ссылки: карточки (React.memo) не перерисовываются, пока над доской тащат другую.
  const openCard = useStableCallback((n: number) => onTask(n));
  const startDrag = useStableCallback((t: TaskRow) => setDrag(t.id));
  const endDrag = useStableCallback(() => {
    setDrag(null);
    setDrop(null);
  });
  const overCard = useStableCallback((t: TaskRow) => {
    const lane = laneOf.get(t.id);
    if (!drag || !lane || lane === DONE) return;
    if (drop?.lane !== lane || drop.before !== t.id) setDrop({ lane, before: t.id });
  });
  const menuFor = useStableCallback((t: TaskRow): CardMenu => {
    const here = laneOf.get(t.id);
    const items: CardMenu["items"] = [{ label: "Открыть задачу", run: () => onTask(t.number) }];
    if (t.status !== "done") {
      const to = lanes.filter((l) => l.key !== here);
      if (to.length) items.push("-");
      for (const l of to) items.push({ label: l.title, run: () => void moveTo(t, l.key, null) });
    }
    if (added.has(t.id))
      items.push("-", {
        label: "Убрать из плана",
        icon: X,
        run: () => run(planAction(qc, "task_plan_remove", { p_task: t.id })),
      });
    return { heading: t.status === "done" ? undefined : "Переместить в этап", items };
  });

  const shiftColumn = (i: number, dir: -1 | 1) => {
    const ids = columns.map((x) => x.id);
    const j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    run(planAction(qc, "task_plan_columns_reorder", { p_ids: ids }));
  };
  const removeColumn = async (lane: Lane) => {
    const n = lane.cards.length;
    const ok = await confirm({
      title: `Удалить этап «${lane.title}»?`,
      description: n
        ? `Его задачи (${n}) вернутся во «${INBOX_TITLE}». Сами задачи не удалятся.`
        : "Задач в этапе нет.",
      confirmLabel: "Удалить этап",
    });
    if (ok) run(planAction(qc, "task_plan_column_delete", { p_id: lane.column }));
  };
  const sortLane = (lane: Lane, mode: StageSort) => {
    if (lane.key === DONE) return setDoneSort(mode);
    const ids = sortBoardTasks(
      lane.cards.map((c) => c.task),
      mode,
    ).map((t) => t.id);
    if (ids.length) run(placePlanCards(qc, lane.column, ids));
  };

  return (
    <AdminShell
      title="Мой план"
      actions={
        <Button onClick={() => setCreating(true)}>
          <Plus className="size-4" /> Новая задача
        </Button>
      }
    >
      <div className="space-y-3">
        <TableToolbar>
          <p className="toolbar-full mr-auto px-1 text-sm text-muted-foreground">
            Новые задачи — во «{INBOX_TITLE}», разложите их по своим этапам. Перенесите в «
            {DONE_TITLE}» — задача завершится.
          </p>
          <Button variant="outline" onClick={() => setAdding(true)}>
            <Search className="size-4" /> Добавить задачу
          </Button>
        </TableToolbar>
        <div className="-mx-1 flex gap-3 overflow-x-auto px-1 pb-2">
          {lanes.map((lane, li) => {
            const over = drop?.lane === lane.key;
            const ci = li - 1;
            return (
              <BoardColumn
                key={lane.key}
                title={lane.title}
                count={lane.cards.length}
                over={over}
                isPending={isPending}
                empty={
                  lane.key === INBOX
                    ? "Новые задачи, где вы исполнитель или соисполнитель"
                    : lane.key === DONE
                      ? "Завершённые задачи"
                      : "Перетащите сюда задачи"
                }
                actions={stageActions({
                  index: li,
                  total: lanes.length,
                  sort: lane.key === DONE ? doneSort : undefined,
                  onRename: () => setRenaming(lane.key),
                  onShift: (dir) => shiftColumn(ci, dir),
                  onSort: (mode) => sortLane(lane, mode),
                  onDelete: () => void removeColumn(lane),
                })}
                renaming={renaming === lane.key}
                onRename={(title) => {
                  setRenaming(null);
                  run(
                    planAction(qc, "task_plan_column_save", { p_id: lane.column, p_title: title }),
                  );
                }}
                onCancelRename={() => setRenaming(null)}
                onDragOver={(e) => {
                  if (!drag) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "move";
                  // Карточки ловят своё (вставить перед ними); сюда — пустое место: в конец.
                  if (!over || drop?.before !== null) setDrop({ lane: lane.key, before: null });
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrop(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  const t = drag ? cards.find((c) => c.task.id === drag)?.task : undefined;
                  if (t) void moveTo(t, lane.key, drop?.lane === lane.key ? drop.before : null);
                  setDrag(null);
                  setDrop(null);
                }}
              >
                {lane.cards.map((c) => (
                  <BoardTaskCard
                    key={c.task.id}
                    task={c.task}
                    tz={tz}
                    // Завершённая живёт в «Готово»: вернуть её — «Вернуть в работу» в карточке.
                    draggable={c.task.status !== "done"}
                    dropBefore={over && drop?.before === c.task.id && drag !== c.task.id}
                    onOpen={openCard}
                    onDragStart={startDrag}
                    onDragEnd={endDrag}
                    onDragOverCard={lane.key === DONE ? undefined : overCard}
                    menuFor={menuFor}
                  />
                ))}
              </BoardColumn>
            );
          })}
          {!isPending && (
            <AddStageTile
              disabled={columns.length >= MAX_COLUMNS}
              onAdd={(title) =>
                planAction(qc, "task_plan_column_save", { p_id: null, p_title: title }).catch(fail)
              }
            />
          )}
        </div>
      </div>
      <Sheet open={!!task} onOpenChange={(o) => !o && onTask(undefined)}>
        <SheetContent className="w-full overflow-y-auto p-4 sm:max-w-5xl sm:p-6">
          <SheetTitle className="sr-only">Задача #{task}</SheetTitle>
          <SheetDescription className="sr-only">Карточка задачи</SheetDescription>
          {task && <TaskCard number={task} onClose={() => onTask(undefined)} />}
        </SheetContent>
      </Sheet>
      <NewTaskDialog
        open={creating}
        onClose={() => setCreating(false)}
        onCreated={() => undefined}
      />
      <AddTaskDialog
        open={adding}
        inPlan={new Set(cards.map((c) => c.task.id))}
        onClose={() => setAdding(false)}
      />
      {confirmDialog}
    </AdminShell>
  );
}

/** Добавить в план видимую задачу (например, из «Поручил»). */
function AddTaskDialog({
  open,
  inPlan,
  onClose,
}: {
  open: boolean;
  inPlan: Set<string>;
  onClose: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex max-h-[85dvh] flex-col sm:max-w-lg">
        {open && <AddTaskList inPlan={inPlan} />}
      </DialogContent>
    </Dialog>
  );
}

function AddTaskList({ inPlan }: { inPlan: Set<string> }) {
  const qc = useQueryClient();
  const { tz } = useTaskClock();
  const [q, setQ] = useState("");
  const query = useDebouncedValue(q.trim(), 300);
  const { data, isPending } = useTaskList({ role: "all", q: query || undefined });
  const rows = (data?.rows ?? []).filter((t) => !inPlan.has(t.id));
  return (
    <>
      <DialogHeader>
        <DialogTitle>Добавить задачу в план</DialogTitle>
        <DialogDescription>
          Свои задачи как исполнителя уже на доске; здесь — остальные: поручил, наблюдаю, проекты.
        </DialogDescription>
      </DialogHeader>
      <DialogBody className="space-y-3">
        <SearchInput
          autoFocus
          value={q}
          onChange={setQ}
          placeholder="Номер или название"
          aria-label="Поиск задачи"
        />
        {isPending ? (
          <Loader2 className="mx-auto size-5 animate-spin text-muted-foreground" />
        ) : rows.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">Ничего не нашлось</p>
        ) : (
          <ul className="divide-y rounded-lg border">
            {rows.slice(0, 50).map((t) => (
              <li key={t.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                <span className="shrink-0 text-muted-foreground">#{t.number}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{t.title}</span>
                  <DeadlineText task={t} tz={tz} className="text-xs" />
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    void planAction(qc, "task_plan_add", { p_task: t.id })
                      .then(() => toast.success(`#${t.number} — во «${INBOX_TITLE}»`))
                      .catch((e) => toast.error(taskErrorText(e)))
                  }
                >
                  <Plus className="size-3.5" /> В план
                </Button>
              </li>
            ))}
          </ul>
        )}
      </DialogBody>
    </>
  );
}
