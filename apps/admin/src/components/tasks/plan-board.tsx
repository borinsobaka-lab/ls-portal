/**
 * «Мой план» (TASKS_CHATS_PLAN.md, этап 2, бриф 1.32; доска — по правилам
 * всех досок, решение владельца 2026-12-17): личная канбан-доска задач.
 * Первый этап — «Входящие» (новые задачи, где я исполнитель или
 * соисполнитель, пока я их никуда не перенёс; сами, без «добавить» —
 * решение владельца 2026-12-18; добавленные раньше вручную остаются, их
 * можно убрать из плана), дальше —
 * свои этапы (по умолчанию «В планах нужно сделать», «Запланировано»,
 * «В процессе»: переименовать, сдвинуть, отсортировать, удалить, добавить),
 * последний — «Готово»: туда переносом задача завершается, завершённые
 * копятся там. Перед «Готово» — «На проверке» (решение владельца
 * 2026-12-18): задачи, которые ждут решения постановщика; этап постоянный,
 * виден, когда в нём есть задачи, карточки оттуда не перетаскиваются
 * (принял — уйдёт в «Готово», вернул — во «Входящие» с пометкой). Карточки перетаскиваются между этапами и внутри этапа; на
 * телефоне — пальцем (подержать и повести) или «Переместить в этап»
 * (подержать и отпустить). Общие части
 * досок — `board-kit.tsx`. Схема — db/migrations/2026-11-08_zzzzzzz_task_plan.sql,
 * 2026-12-17_zzzzzzzzz_task_boards.sql.
 */
import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Plus, X } from "lucide-react";
import { toast } from "sonner";

import { AdminShell } from "@/components/admin-shell";
import { TableToolbar, ToolbarReset } from "@/components/table-toolbar";
import { useConfirm } from "@/components/confirm-dialog";
import {
  AddStageTile,
  BoardColumn,
  BoardScroller,
  BoardTaskCard,
  type CardMenu,
} from "@/components/tasks/board-kit";
import { TaskModal } from "@/components/tasks/task-card";
import { taskFilterItems, useTaskFilterRefs } from "@/components/tasks/task-filters";
import { NewTaskDialog } from "@/components/tasks/task-form";
import { Button } from "@/components/ui/button";
import { InfoNote } from "@/components/ui/form-field";
import { useRememberedState } from "@/hooks/use-remembered-state";
import {
  DONE_COLOR,
  DONE_TITLE,
  INBOX_COLOR,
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
  usePlanDone,
  useTaskClock,
  useTaskPlan,
} from "@/lib/tasks/data";
import { usePeople } from "@/lib/chats/people";
import {
  cleanFilters,
  creatorOf,
  hasExtraFilters,
  matchTaskFilters,
  planColumnCards,
  planMoveOrder,
  rememberedTaskFilters,
  taskPerms,
} from "@/lib/tasks/logic";
import { parseTaskFilters } from "@/lib/tasks/search";
import { minuteNow, useStableCallback } from "@/lib/tasks/stable";
import type { PlanCard, TaskFilters, TaskRow } from "@/lib/tasks/types";
import { readFilters, writeFilters } from "@/lib/remembered-filters";

const INBOX = "inbox";
const REVIEW = "review";
const DONE = "done";
const REVIEW_TITLE = "На проверке";
const REVIEW_HINT = "Задача у постановщика на проверке — дождитесь его решения";
/** «?» у этапов с заложенной логикой; свои этапы человек называет сам. */
const TIPS = {
  inbox:
    "Сюда сами попадают новые задачи, которые вам поставили или которые вы поставили себе, и те, что вернули на доработку. Перенесите задачу в свой этап — она станет «В работе».",
  review:
    "Вы сдали задачу, а постановщик её ещё не принял. Примет — она перейдёт в «Готово», вернёт — снова появится во «Входящих» с его комментарием.",
  done: "Перенесите сюда задачу — она завершится. Если постановщик попросил проверку, задача сначала встанет в «На проверке» и попадёт сюда, когда он её примет.",
};
const MAX_COLUMNS = 10;
const FILTERS_KEY = "task-plan";

type Lane = {
  key: string;
  title: string;
  column: string | null;
  color?: string | null;
  tip?: string;
  cards: PlanCard[];
};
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
  const { name } = usePeople();
  const { confirm, confirmDialog } = useConfirm();
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [drag, setDrag] = useState<string | null>(null);
  const [drop, setDrop] = useState<Drop | null>(null);
  const [doneSort, setDoneSort] = useRememberedState<StageSort>(
    "tasks-plan",
    "doneSort",
    "created",
  );
  // Фильтры доски (решение владельца 2026-12-18): все открытые задачи плана уже
  // в браузере — фильтруем здесь; порядок и переносы считаются по всей доске.
  const [filters, setFilters] = useState<TaskFilters>(() => {
    const f = parseTaskFilters(readFilters(FILTERS_KEY) ?? {});
    return cleanFilters({
      project: f.project,
      deadline: f.deadline,
      tag: f.tag,
      urgent: f.urgent,
      creator: f.creator,
      coassignee: f.coassignee,
    });
  });
  useEffect(() => {
    writeFilters(FILTERS_KEY, rememberedTaskFilters(filters));
  }, [filters]);
  const patch = (p: Partial<TaskFilters>) => setFilters((f) => cleanFilters({ ...f, ...p }));
  const refs = useTaskFilterRefs();
  const filtered = hasExtraFilters(filters);
  const minute = minuteNow();
  const columns = useMemo(() => data?.columns ?? [], [data]);
  const first = useMemo(() => data?.cards ?? [], [data]);
  // Завершённые сверх первых 50 — догружаются, когда «Готово» долистали.
  const doneMore = usePlanDone(first.filter((c) => c.task.status === "done").length);
  const cards = useMemo(() => {
    if (!doneMore.cards.length) return first;
    const ids = new Set(first.map((c) => c.task.id));
    return [...first, ...doneMore.cards.filter((c) => !ids.has(c.task.id))];
  }, [first, doneMore.cards]);
  /** В работе: у них место на доске; на проверке — свой этап; завершённые — в «Готово». */
  const open = useMemo(
    () => cards.filter((c) => c.task.status !== "done" && c.task.status !== "review"),
    [cards],
  );
  const lanes = useMemo((): Lane[] => {
    const done = cards.filter((c) => c.task.status === "done");
    const byTask = new Map(done.map((c) => [c.task.id, c]));
    const review = sortBoardTasks(
      cards.filter((c) => c.task.status === "review").map((c) => c.task),
      "deadline",
    );
    const reviewById = new Map(cards.map((c) => [c.task.id, c]));
    return [
      {
        key: INBOX,
        title: INBOX_TITLE,
        column: null,
        color: INBOX_COLOR,
        tip: TIPS.inbox,
        cards: planColumnCards(open, null),
      },
      ...columns.map((c) => ({
        key: c.id,
        title: c.title,
        column: c.id,
        color: c.color ?? null,
        cards: planColumnCards(open, c.id),
      })),
      ...(review.length
        ? [
            {
              key: REVIEW,
              title: REVIEW_TITLE,
              column: null,
              tip: TIPS.review,
              cards: review.map((t) => reviewById.get(t.id)!),
            },
          ]
        : []),
      {
        key: DONE,
        title: DONE_TITLE,
        column: null,
        color: DONE_COLOR,
        tip: TIPS.done,
        cards: sortBoardTasks(
          done.map((c) => c.task),
          doneSort,
        ).map((t) => byTask.get(t.id)!),
      },
    ];
  }, [cards, open, columns, doneSort]);
  /** Что видно на доске: те же этапы, карточки — под фильтр. */
  const shownLanes = useMemo((): Lane[] => {
    if (!filtered) return lanes;
    const now = new Date(minute);
    return lanes.map((l) => ({
      ...l,
      cards: l.cards.filter((c) => matchTaskFilters(c.task, filters, now, tz)),
    }));
  }, [lanes, filtered, filters, minute, tz]);
  const laneOf = useMemo(() => {
    const m = new Map<string, string>();
    for (const l of lanes) for (const c of l.cards) m.set(c.task.id, l.key);
    return m;
  }, [lanes]);
  const added = useMemo(() => new Set(cards.filter((c) => c.added).map((c) => c.task.id)), [cards]);

  const fail = (e: unknown) => toast.error(taskErrorText(e));
  const run = (p: Promise<unknown>) => void p.catch(fail);

  const moveTo = async (t: TaskRow, laneKey: string, before: string | null) => {
    if (t.status === "review") {
      toast.info(REVIEW_HINT);
      return;
    }
    if (laneKey === DONE || laneKey === REVIEW) {
      if (t.status === "done") return;
      if (!taskPerms(t).actions.some((a) => a.action === "complete")) {
        toast.info(
          t.my_roles.includes("coassignee")
            ? "Завершает задачу исполнитель — вы соисполнитель"
            : "Завершить эту задачу может её исполнитель или постановщик",
        );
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
    if (!drag || !lane || lane === DONE || lane === REVIEW) return;
    if (drop?.lane !== lane || drop.before !== t.id) setDrop({ lane, before: t.id });
  });
  const touchDrop = useStableCallback(
    (t: TaskRow, laneKey: string, before: string | null) => void moveTo(t, laneKey, before),
  );
  const menuFor = useStableCallback((t: TaskRow): CardMenu => {
    const here = laneOf.get(t.id);
    const menu: CardMenu = {};
    if (t.status !== "done" && t.status !== "review")
      menu.moveTo = lanes
        .filter((l) => l.key !== here && l.key !== REVIEW)
        .map((l) => ({ label: l.title, run: () => void moveTo(t, l.key, null) }));
    if (added.has(t.id))
      menu.extra = [
        {
          label: "Убрать из плана",
          icon: X,
          run: () => run(planAction(qc, "task_plan_remove", { p_task: t.id })),
        },
      ];
    return menu;
  });
  /** Пометка карточки: кто проверяет; вернули на доработку — с комментарием. */
  const noteOf = (c: PlanCard): { text: string; tone: "muted" | "warning" } | null => {
    if (c.task.status === "review") {
      const who = creatorOf(c.task);
      return { text: who ? `Проверяет: ${name(who)}` : "Ждёт проверки", tone: "muted" };
    }
    if (c.returned)
      return {
        text: c.returned.comment
          ? `Вернули на доработку: ${c.returned.comment}`
          : "Вернули на доработку",
        tone: "warning",
      };
    return null;
  };
  /** Этапы без «На проверке»: сдвиг и меню считаются по ним. */
  const stageTotal = columns.length + 2;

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
        <InfoNote variant="help">
          Здесь все ваши задачи, где вы исполнитель или соисполнитель. Новые — во «{INBOX_TITLE}»,
          разложите их по своим этапам — задача станет «В работе». Перенесите в «{DONE_TITLE}» —
          задача завершится; с проверкой — встанет в «{REVIEW_TITLE}», пока постановщик не решит.
        </InfoNote>
        <TableToolbar>
          {taskFilterItems({
            filters,
            set: patch,
            refs,
            id: "plan",
            show: ["project", "deadline", "tag", "urgent", "creator", "coassignee"],
          })}
          <ToolbarReset active={filtered} onReset={() => setFilters({})} />
        </TableToolbar>
        <BoardScroller>
          {shownLanes.map((lane, li) => {
            // Сортировка и удаление этапа — по всем его задачам, не только под фильтр.
            const full = lanes[li];
            const over = drop?.lane === lane.key;
            const ci = li - 1;
            return (
              <BoardColumn
                key={lane.key}
                title={lane.title}
                tip={lane.tip}
                color={lane.color}
                onColor={
                  lane.column
                    ? (color) =>
                        run(
                          planAction(qc, "task_plan_column_color", {
                            p_id: lane.column,
                            p_color: color,
                          }),
                        )
                    : undefined
                }
                count={lane.cards.length}
                over={over}
                dropKey={lane.key}
                ordered={lane.key !== DONE && lane.key !== REVIEW}
                hasMore={lane.key === DONE ? doneMore.hasMore : undefined}
                onLoadMore={lane.key === DONE ? doneMore.loadMore : undefined}
                isPending={isPending}
                empty={
                  filtered
                    ? "Под фильтр ничего не подошло"
                    : lane.key === INBOX
                      ? "Новые задачи, где вы исполнитель или соисполнитель"
                      : lane.key === REVIEW
                        ? REVIEW_HINT
                        : lane.key === DONE
                          ? "Завершённые задачи"
                          : "Перетащите сюда задачи"
                }
                actions={
                  lane.key === REVIEW
                    ? undefined
                    : stageActions({
                        index: lane.key === DONE ? stageTotal - 1 : li,
                        total: stageTotal,
                        sort: lane.key === DONE ? doneSort : undefined,
                        onRename: () => setRenaming(lane.key),
                        onShift: (dir) => shiftColumn(ci, dir),
                        onSort: (mode) => sortLane(full, mode),
                        onDelete: () => void removeColumn(full),
                      })
                }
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
                {lane.cards.map((c) => {
                  const note = noteOf(c);
                  return (
                    <BoardTaskCard
                      key={c.task.id}
                      task={c.task}
                      tz={tz}
                      note={note?.text}
                      noteTone={note?.tone}
                      avatar="creator"
                      // Завершённая живёт в «Готово», на проверке — у постановщика.
                      draggable={c.task.status !== "done" && c.task.status !== "review"}
                      dropBefore={over && drop?.before === c.task.id && drag !== c.task.id}
                      onOpen={openCard}
                      onDragStart={startDrag}
                      onDragEnd={endDrag}
                      onDragOverCard={
                        lane.key === DONE || lane.key === REVIEW ? undefined : overCard
                      }
                      onTouchDrop={touchDrop}
                      menuFor={menuFor}
                    />
                  );
                })}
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
        </BoardScroller>
      </div>
      <TaskModal number={task} onClose={() => onTask(undefined)} />
      <NewTaskDialog
        open={creating}
        onClose={() => setCreating(false)}
        onCreated={() => undefined}
      />
      {confirmDialog}
    </AdminShell>
  );
}
