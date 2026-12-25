/**
 * Проект (TASKS_CHATS_PLAN.md, 4.10): «Задачи» — канбаном по этапам (по
 * умолчанию; решение владельца 2026-12-17) или списком, с поиском, фильтрами,
 * группировкой списка и дорожками канбана по исполнителям. Этапы правят на
 * самой доске (`board-kit.tsx`: «⋯» этапа, «Добавить этап»): первый —
 * «Входящие», последний — «Готово» (перенос туда завершает задачу,
 * завершённые копятся там). «Участники» (роли, из подразделения, добавить,
 * выйти), «Настройки» — окном (владелец и модераторы: проект, архив, удаление). Чат
 * проекта — в «Чатах» → «Проекты».
 */
import { memo, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { MessageSquare, Plus, Settings, UserMinus, UserPlus } from "lucide-react";
import { toast } from "sonner";

import { PALETTE_TONES, paletteKeyOfHex } from "@/lib/palette";
import { MarkIcon } from "@/components/mark-icon";
import { AdminShell } from "@/components/admin-shell";
import { useConfirm } from "@/components/confirm-dialog";
import { MarkdownDescription } from "@/components/markdown-description";
import { TableToolbar, ToolbarReset, ToolbarSearch } from "@/components/table-toolbar";
import {
  AddStageTile,
  BoardColumn,
  BoardScroller,
  BoardTaskCard,
  type CardMenu,
} from "@/components/tasks/board-kit";
import {
  DONE_COLOR,
  INBOX_COLOR,
  INBOX_TITLE,
  sortBoardTasks,
  stageActions,
} from "@/lib/tasks/board";
import { taskFilterItems, useTaskFilterRefs } from "@/components/tasks/task-filters";
import { ProjectSettingsDialog } from "@/components/tasks/project-form";
import { PeopleField, PersonLine } from "@/components/tasks/task-bits";
import { NewTaskDialog } from "@/components/tasks/task-form";
import { BulkBar } from "@/components/tasks/task-bulk";
import { TaskModal } from "@/components/tasks/task-card";
import { BoardLimitNote, TaskTable } from "@/components/tasks/task-table";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { CountBadge, StatusChip } from "@/components/ui/status-chip";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { useStaffProfile } from "@/hooks/use-staff-profile";
import { usePeople } from "@/lib/chats/people";
import {
  invalidateTasks,
  projectQuery,
  setTaskStatus,
  taskAction,
  taskErrorText,
  useDoneTasks,
  useTaskClock,
  BOARD_PAGES,
  useTaskList,
} from "@/lib/tasks/data";
import {
  cleanFilters,
  rememberedTaskFilters,
  DEADLINE_RULE_LABEL,
  groupTasks,
  hasExtraFilters,
  PROJECT_KIND_LABEL,
  PROJECT_ROLE_LABEL,
  taskColumnSort,
  taskPerms,
  toggleTaskSort,
} from "@/lib/tasks/logic";
import { parseTaskFilters } from "@/lib/tasks/search";
import { useTaskSelection } from "@/lib/tasks/selection";
import { minuteNow, useDropHighlight, useStableCallback } from "@/lib/tasks/stable";
import type { ProjectFull, ProjectRole, TaskFilters, TaskRow } from "@/lib/tasks/types";
import { readFilters, writeFilters } from "@/lib/remembered-filters";
import { FieldHint } from "@/components/ui/field-hint";

export type ProjectTab = "tasks" | "members" | "settings";

export function ProjectPage({
  projectId,
  tab: asked,
  view,
  task,
  onSearch,
}: {
  projectId: string;
  tab: ProjectTab;
  view: "list" | "board";
  task: number | undefined;
  onSearch: (s: { tab?: ProjectTab; view?: "list" | "board"; task?: number }) => void;
}) {
  const qc = useQueryClient();
  const { data: project, isPending, error } = useQuery(projectQuery(projectId));
  const [creating, setCreating] = useState(false);
  // «Настройки» — окном над задачами; прежний адрес `?tab=settings` открывает его.
  const [settings, setSettings] = useState(asked === "settings");
  const tab = asked === "settings" ? "tasks" : asked;
  // Фильтры задач проекта помнятся между заходами (в адресе — вкладка и вид).
  const [filters, setFilters] = useState<TaskFilters>(() =>
    parseTaskFilters(readFilters(`task-project:${projectId}`) ?? {}),
  );
  useEffect(() => {
    writeFilters(`task-project:${projectId}`, rememberedTaskFilters(filters));
  }, [filters, projectId]);
  const [q, setQ] = useState("");
  const debounced = useDebouncedValue(q.trim(), 300);
  const refs = useTaskFilterRefs();
  const patch = (p: Partial<TaskFilters>) => setFilters((f) => cleanFilters({ ...f, ...p }));
  // У списка и канбана фильтры свои: статус и «Завершённые» — только списку.
  const shown = useMemo(
    () =>
      cleanFilters(
        view === "list"
          ? { ...filters, q: debounced || undefined }
          : {
              ...filters,
              q: debounced || undefined,
              status: undefined,
              done: undefined,
              sort: undefined,
              dir: undefined,
              group: filters.group === "assignee" ? "assignee" : undefined,
            },
      ),
    [filters, debounced, view],
  );

  if (isPending)
    return (
      <AdminShell title="Проект">
        <Skeleton className="h-64 w-full" />
      </AdminShell>
    );
  if (error || !project)
    return (
      <AdminShell title="Проект">
        <div className="rounded-lg border bg-background p-6 sm:p-8 text-center">
          <p className="font-medium">Проект не найден</p>
          <p className="mt-1 text-sm text-muted-foreground">
            Его удалили, или он закрытый — его видят только участники.
          </p>
          <Button variant="outline" className="mt-4" asChild>
            <Link to="/tasks">К задачам</Link>
          </Button>
        </div>
      </AdminShell>
    );

  const iconTone = PALETTE_TONES[paletteKeyOfHex(project.color) ?? "gray"];

  return (
    <AdminShell
      title={project.title}
      actions={
        project.my_role && !project.archived_at ? (
          <Button onClick={() => setCreating(true)}>
            <Plus className="size-4" /> Новая задача
          </Button>
        ) : !project.my_role && project.visibility === "open" && !project.archived_at ? (
          // Открытый проект виден в меню всем — вступить можно прямо здесь.
          <Button
            onClick={() =>
              void taskAction(qc, "task_project_join", { p_project: project.id })
                .then(() => {
                  void qc.invalidateQueries({ queryKey: ["chat_list"] });
                  toast.success(`Вы в проекте «${project.title}»`);
                })
                .catch((e) => toast.error(taskErrorText(e)))
            }
          >
            <UserPlus className="size-4" /> Вступить
          </Button>
        ) : undefined
      }
    >
      <div className="space-y-3">
        <div className="space-y-2 rounded-lg border bg-background p-3 sm:px-4">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
            <span className="inline-flex items-center gap-2">
              <span
                className="flex size-9 shrink-0 items-center justify-center rounded-full"
                style={{ background: iconTone[0], color: iconTone[1] }}
              >
                <MarkIcon icon={project.icon} className="size-5" />
              </span>
              {PROJECT_KIND_LABEL[project.kind]}
            </span>
            <StatusChip tone={project.visibility === "open" ? "info" : "neutral"}>
              {project.visibility === "open" ? "Открытый" : "Закрытый"}
            </StatusChip>
            {project.archived_at && <StatusChip tone="warning">В архиве</StatusChip>}
            {project.my_role && (
              <span className="text-muted-foreground">
                Вы — {PROJECT_ROLE_LABEL[project.my_role].toLowerCase()}
              </span>
            )}
            <span className="text-muted-foreground">
              {DEADLINE_RULE_LABEL[project.deadline_rule]}
            </span>
            <div className="ml-auto flex flex-wrap items-center gap-2">
              {project.can_manage && (
                <Button variant="outline" size="sm" onClick={() => setSettings(true)}>
                  <Settings className="size-4" /> Настройки
                </Button>
              )}
              {project.chat_id && project.my_role && (
                <Button size="sm" asChild>
                  <Link to="/chats/$chatId" params={{ chatId: project.chat_id }}>
                    <MessageSquare className="size-4" /> Чат проекта
                  </Link>
                </Button>
              )}
            </div>
          </div>
          {project.description && (
            <MarkdownDescription
              text={project.description}
              className="max-w-3xl text-muted-foreground"
            />
          )}
        </div>

        <Tabs value={tab} onValueChange={(t) => onSearch({ tab: t as ProjectTab, view, task })}>
          <TableToolbar
            tabs={
              <TabsList>
                <TabsTrigger value="tasks">Задачи</TabsTrigger>
                <TabsTrigger value="members">Участники · {project.member_count}</TabsTrigger>
              </TabsList>
            }
          >
            {tab === "tasks" && (
              <SegmentedControl
                aria-label="Вид"
                value={view}
                onChange={(v) => onSearch({ tab: "tasks", view: v, task })}
                options={[
                  { value: "board", label: "Канбан" },
                  { value: "list", label: "Список" },
                ]}
              />
            )}
            {tab === "tasks" && (
              <ToolbarSearch value={q} onChange={setQ} placeholder="Название, описание" />
            )}
            {tab === "tasks" &&
              taskFilterItems({
                filters: shown,
                set: patch,
                refs,
                id: "project",
                show:
                  view === "list"
                    ? ["status", "deadline", "tag", "sort", "group", "creator", "assignee", "done"]
                    : ["deadline", "tag", "group", "creator", "assignee"],
                groups: view === "list" ? ["assignee", "status", "deadline"] : ["assignee"],
                board: view !== "list",
              })}
            {tab === "tasks" && (
              <ToolbarReset
                active={hasExtraFilters(shown)}
                onReset={() => {
                  setQ("");
                  setFilters(
                    cleanFilters({ group: filters.group, sort: filters.sort, dir: filters.dir }),
                  );
                }}
              />
            )}
          </TableToolbar>
          <TabsContent value="tasks" className="mt-3">
            <ProjectTasks
              project={project}
              view={view}
              filters={shown}
              onFilters={patch}
              task={task}
              onSearch={onSearch}
            />
          </TabsContent>
          <TabsContent value="members" className="mt-3">
            <ProjectMembers project={project} />
          </TabsContent>
        </Tabs>
      </div>
      {project.can_manage && (
        <ProjectSettingsDialog
          project={project}
          open={settings}
          onClose={() => {
            setSettings(false);
            if (asked === "settings") onSearch({ tab: "tasks", view, task });
          }}
          danger={<DangerZone project={project} />}
        />
      )}
      <NewTaskDialog
        open={creating}
        onClose={() => setCreating(false)}
        initialProject={project.id}
        onCreated={(numbers) =>
          onSearch({ tab: "tasks", view, task: numbers.length === 1 ? numbers[0] : undefined })
        }
      />
    </AdminShell>
  );
}

function ProjectTasks({
  project,
  view,
  filters,
  onFilters,
  task,
  onSearch,
}: {
  project: ProjectFull;
  view: "list" | "board";
  filters: TaskFilters;
  onFilters: (patch: Partial<TaskFilters>) => void;
  task: number | undefined;
  onSearch: (s: { tab?: ProjectTab; view?: "list" | "board"; task?: number }) => void;
}) {
  const { tz } = useTaskClock();
  const { data, isPending } = useTaskList({ ...filters, project: project.id }, BOARD_PAGES);
  // Канбан: завершённые копятся в «Готово» все (решение владельца 2026-12-18) —
  // отдельным списком, догружаются при прокрутке колонки.
  const done = useDoneTasks({ ...filters, project: project.id }, view === "board");
  const rows = useMemo(() => {
    const open = data?.rows ?? [];
    if (view === "list") return open;
    const ids = new Set(open.map((r) => r.id));
    return [...open, ...done.rows.filter((r) => !ids.has(r.id))];
  }, [data, done.rows, view]);
  const selection = useTaskSelection();
  const selected = rows.filter((r) => selection.ids.has(r.id));
  const filtered = hasExtraFilters(filters);
  const open = (n: number | undefined) => onSearch({ tab: "tasks", view, task: n });
  return (
    <div className="space-y-3">
      {view === "list" && selected.length > 0 && (
        <BulkBar tasks={selected} onClear={selection.clear} />
      )}
      {view === "list" ? (
        <TaskTable
          selection={selection}
          rows={rows}
          isPending={isPending}
          tz={tz}
          active={task}
          onOpen={open}
          groupBy={filters.group}
          groupBatches={!filters.group}
          sort={taskColumnSort(filters)}
          onSort={(key) => onFilters(toggleTaskSort(filters, key))}
          showProject={false}
          empty={filtered ? "Под фильтр ничего не подошло." : "В проекте пока нет задач."}
        />
      ) : (
        <Board
          project={project}
          rows={rows}
          lanes={filters.group === "assignee"}
          filtered={filtered}
          isPending={isPending}
          tz={tz}
          onOpen={open}
          doneMore={{ hasMore: done.hasMore, onLoadMore: done.loadMore }}
        />
      )}
      {data?.hasMore && <BoardLimitNote shown={rows.length} />}
      <TaskModal number={task} onClose={() => open(undefined)} />
    </div>
  );
}

function Board({
  project,
  rows,
  lanes,
  filtered,
  isPending,
  tz,
  onOpen,
  doneMore,
}: {
  project: ProjectFull;
  rows: TaskRow[];
  /** Догрузка завершённых — последнему этапу («Готово»). */
  doneMore: { hasMore: boolean; onLoadMore: () => void };
  /** Дорожки по исполнителям: у каждого — свой ряд колонок. */
  lanes: boolean;
  filtered: boolean;
  isPending: boolean;
  tz: string;
  onOpen: (n: number) => void;
}) {
  const qc = useQueryClient();
  const { name } = usePeople();
  const { confirm, confirmDialog } = useConfirm();
  const dragRef = useRef<TaskRow | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const stages = project.stages;
  const first = stages[0]?.id;
  const last = stages[stages.length - 1]?.id;
  const manage = project.can_manage && !project.archived_at;
  const fail = (e: unknown) => toast.error(taskErrorText(e));

  const move = async (t: TaskRow, stage: string) => {
    if ((t.stage_id ?? first) === stage) return;
    const perms = taskPerms(t);
    if (!perms.worker && !project.can_manage) {
      toast.info("Этап меняют исполнители задачи и ведущие проекта");
      return;
    }
    try {
      // В «Готово» — задача завершается (у кого есть «Завершить»; с проверкой — «На проверку»).
      if (
        stage === last &&
        t.status !== "done" &&
        perms.actions.some((a) => a.action === "complete")
      )
        await setTaskStatus(qc, t, "complete");
      await taskAction(qc, "task_set_stage", { p_task: t.id, p_stage: stage });
    } catch (e) {
      fail(e);
    }
  };
  const call = (fn: string, args: Record<string, unknown>) => taskAction(qc, fn, args).catch(fail);
  const shift = (i: number, dir: -1 | 1) => {
    const ids = stages.map((s) => s.id);
    [ids[i], ids[i + dir]] = [ids[i + dir], ids[i]];
    void call("task_stages_reorder", { p_project: project.id, p_ids: ids });
  };
  const remove = async (s: Stage) => {
    const n = rows.filter((t) => (t.stage_id ?? first) === s.id).length;
    const ok = await confirm({
      title: `Удалить этап «${s.title}»?`,
      description: n
        ? `Его задачи (${n}) перейдут во «${INBOX_TITLE}». Сами задачи не удалятся.`
        : "Задач в этапе нет.",
      confirmLabel: "Удалить этап",
    });
    if (ok) void call("task_stage_delete", { p_id: s.id });
  };
  const actionsOf = (s: Stage, i: number) =>
    manage
      ? stageActions({
          index: i,
          total: stages.length,
          sort: s.sort_mode ?? "deadline",
          onRename: () => setRenaming(s.id),
          onShift: (dir) => shift(i, dir),
          onSort: (mode) => void call("task_stage_sort", { p_id: s.id, p_mode: mode }),
          onDelete: () => void remove(s),
        })
      : undefined;

  // Постоянные ссылки: колонки и карточки (React.memo) не перерисовываются зря.
  const onMove = useStableCallback((t: TaskRow, stage: string) => void move(t, stage));
  const open = useStableCallback(onOpen);
  const menuFor = useStableCallback((t: TaskRow): CardMenu => {
    if (t.status === "done") return {};
    const here = t.stage_id ?? first;
    return {
      moveTo: stages
        .filter((s) => s.id !== here)
        .map((s) => ({ label: s.title, run: () => void move(t, s.id) })),
    };
  });
  const lane = (laneRows: TaskRow[], withAdd: boolean) => (
    <BoardScroller>
      {stages.map((s, i) => (
        <StageColumn
          key={s.id}
          stage={s}
          first={first}
          last={last}
          rows={laneRows}
          compact={lanes}
          isPending={isPending}
          tz={tz}
          dragRef={dragRef}
          actions={actionsOf(s, i)}
          onColor={
            manage && i > 0 && i < stages.length - 1
              ? (color) => void call("task_stage_color", { p_id: s.id, p_color: color })
              : undefined
          }
          renaming={renaming === s.id}
          onRename={(title) => {
            setRenaming(null);
            void call("task_stage_save", { p_project: project.id, p_id: s.id, p_title: title });
          }}
          onCancelRename={() => setRenaming(null)}
          onOpen={open}
          onMove={onMove}
          menuFor={menuFor}
          more={s.id === last ? doneMore : undefined}
        />
      ))}
      {withAdd && manage && (
        <AddStageTile
          disabled={stages.length >= 20}
          onAdd={(title) =>
            call("task_stage_save", { p_project: project.id, p_id: null, p_title: title })
          }
        />
      )}
    </BoardScroller>
  );
  // «Сейчас» — до минуты: дорожки не пересчитываются на каждую отрисовку.
  const minute = minuteNow();
  const groups = useMemo(
    () => (lanes ? groupTasks(rows, "assignee", { now: new Date(minute), tz, name }) : []),
    [lanes, rows, tz, name, minute],
  );
  return (
    <div className="space-y-2">
      {!lanes || isPending ? (
        lane(rows, true)
      ) : groups.length === 0 ? (
        <p className="rounded-lg border bg-background py-12 text-center text-muted-foreground">
          {filtered ? "Под фильтр ничего не подошло." : "В проекте пока нет задач."}
        </p>
      ) : (
        groups.map((g, gi) => (
          <section key={g.key} className="space-y-2">
            <h3 className="flex items-center gap-2 text-sm font-semibold">
              {g.userId ? <PersonLine id={g.userId} size="xs" /> : g.title}
              <CountBadge count={g.rows.length} tone="quiet" />
            </h3>
            {lane(g.rows, gi === 0)}
          </section>
        ))
      )}
      {confirmDialog}
    </div>
  );
}

/** «?» у первого и последнего этапа: у них своя логика, у остальных — нет. */
const TIPS = {
  inbox:
    "Сюда попадают новые задачи проекта и те, что вернули на доработку. Перенесите задачу в другой этап — она станет «В работе».",
  done: "Перенесите сюда задачу — она завершится. Если постановщик попросил проверку, она уйдёт ему «На проверку» и завершится, когда он её примет.",
};

type Stage = ProjectFull["stages"][number];
/** Карточка, которую сейчас тащат: в ref — перетаскивание не перерисовывает доску. */
type DragRef = RefObject<TaskRow | null>;

/** Колонка этапа. Подсветка при перетаскивании — своё состояние колонки. */
const StageColumn = memo(function StageColumn({
  stage,
  first,
  last,
  rows,
  compact,
  isPending,
  tz,
  dragRef,
  actions,
  onColor,
  renaming,
  onRename,
  onCancelRename,
  onOpen,
  onMove,
  menuFor,
  more,
}: {
  stage: Stage;
  /** Догрузка завершённых (этап «Готово»). */
  more?: { hasMore: boolean; onLoadMore: () => void };
  /** Первый этап: задача без этапа — в нём. */
  first: string | undefined;
  /** Последний этап — «Готово». */
  last: string | undefined;
  rows: TaskRow[];
  compact: boolean;
  isPending: boolean;
  tz: string;
  dragRef: DragRef;
  actions: ReturnType<typeof stageActions> | undefined;
  /** Цвет меняет ведущий проекта — кроме «Входящих» и «Готово». */
  onColor: ((color: string | null) => void) | undefined;
  renaming: boolean;
  onRename: (title: string) => void;
  onCancelRename: () => void;
  onOpen: (n: number) => void;
  onMove: (t: TaskRow, stage: string) => void;
  menuFor: (t: TaskRow) => CardMenu;
}) {
  const [over, setOver] = useDropHighlight();
  const mode = stage.sort_mode ?? "deadline";
  const list = useMemo(
    () =>
      sortBoardTasks(
        rows.filter((t) => (t.stage_id ?? first) === stage.id),
        mode,
      ),
    [rows, first, stage.id, mode],
  );
  const startDrag = useStableCallback((t: TaskRow) => {
    dragRef.current = t;
  });
  const endDrag = useStableCallback(() => {
    dragRef.current = null;
  });
  const touchDrop = useStableCallback((t: TaskRow, key: string) => onMove(t, key));
  return (
    <BoardColumn
      title={stage.title}
      tip={stage.id === first ? TIPS.inbox : stage.id === last ? TIPS.done : undefined}
      color={stage.id === first ? INBOX_COLOR : stage.id === last ? DONE_COLOR : stage.color}
      onColor={onColor}
      count={list.length}
      over={over}
      actions={actions}
      renaming={renaming}
      onRename={onRename}
      onCancelRename={onCancelRename}
      isPending={isPending}
      compact={compact}
      hasMore={more?.hasMore}
      onLoadMore={more?.onLoadMore}
      dropKey={stage.id}
      onDragOver={(e) => {
        if (!dragRef.current) return;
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
        if (t) onMove(t, stage.id);
      }}
    >
      {list.map((t) => (
        <BoardTaskCard
          key={t.id}
          task={t}
          tz={tz}
          // Завершённая живёт в «Готово»: вернуть её — «Вернуть в работу» в карточке.
          draggable={t.status !== "done"}
          onOpen={onOpen}
          onDragStart={startDrag}
          onDragEnd={endDrag}
          onTouchDrop={touchDrop}
          menuFor={menuFor}
        />
      ))}
    </BoardColumn>
  );
});

/** Что может каждая роль — за «?» у колонки «Роль в проекте». */
const ROLE_HELP: Record<ProjectRole, string> = {
  owner:
    "Всё, что модератор, и ещё: удаляет проект, назначает и снимает владельцев. Последнего владельца убрать нельзя.",
  moderator:
    "Ведёт проект: настройки, состав, этапы доски и шаблоны; правит любую задачу проекта, как её постановщик.",
  member:
    "Видит все задачи проекта и ставит свои. Чужие задачи не правит — только те, где он постановщик или исполнитель.",
};

function RolesHelp() {
  return (
    <span className="block space-y-1.5">
      {(Object.keys(PROJECT_ROLE_LABEL) as ProjectRole[]).map((r) => (
        <span key={r} className="block">
          <b>{PROJECT_ROLE_LABEL[r]}.</b> {ROLE_HELP[r]}
        </span>
      ))}
    </span>
  );
}

function ProjectMembers({ project }: { project: ProjectFull }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { data: profile } = useStaffProfile();
  const me = profile?.id ?? "";
  const { confirm, confirmDialog } = useConfirm();
  const call = (fn: string, args: Record<string, unknown>) =>
    taskAction(qc, fn, args)
      .then(() => qc.invalidateQueries({ queryKey: ["chat_list"] }))
      .catch((e) => toast.error(taskErrorText(e)));
  const canRole = (role: ProjectRole) =>
    project.my_role === "owner" || (project.can_manage && role !== "owner");
  return (
    <div className="max-w-3xl space-y-3">
      {project.can_manage && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-background p-3">
          <span className="flex items-center gap-1 text-sm font-medium">
            Добавить участников
            <FieldHint>Новые люди — с ролью «Участник». Роль меняется в строке человека.</FieldHint>
          </span>
          <PeopleField
            reach="watch"
            title="Добавить в проект"
            value={[]}
            exclude={project.members.map((m) => m.user_id)}
            onChange={(ids) =>
              ids.length &&
              void call("task_project_members_add", {
                p_project: project.id,
                p_users: ids,
                p_role: "member",
              })
            }
          />
        </div>
      )}
      <div className="divide-y rounded-lg border bg-background">
        <div className="flex items-center justify-between gap-3 px-3 py-2 text-sm text-muted-foreground">
          <span>Участник</span>
          <span className="flex items-center gap-1">
            Роль в проекте
            <FieldHint>
              <RolesHelp />
            </FieldHint>
          </span>
        </div>
        {project.members.map((m) => (
          <div key={m.user_id} className="flex flex-wrap items-center gap-3 px-3 py-2.5">
            <PersonLine id={m.user_id} className="min-w-0 flex-1" />
            {m.source === "unit" && <StatusChip tone="neutral">из подразделения</StatusChip>}
            {canRole(m.role) ? (
              <Select
                value={m.role}
                onValueChange={(role) =>
                  void call("task_project_member_set_role", {
                    p_project: project.id,
                    p_user: m.user_id,
                    p_role: role,
                  })
                }
              >
                <SelectTrigger className="w-36" aria-label="Роль" title={ROLE_HELP[m.role]}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(Object.keys(PROJECT_ROLE_LABEL) as ProjectRole[])
                    .filter((r) => r !== "owner" || project.my_role === "owner")
                    .map((r) => (
                      <SelectItem key={r} value={r}>
                        {PROJECT_ROLE_LABEL[r]}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            ) : (
              <span className="text-sm text-muted-foreground">{PROJECT_ROLE_LABEL[m.role]}</span>
            )}
            {m.source === "manual" && (m.user_id === me || canRole(m.role)) && (
              <Button
                variant="ghost"
                size="icon"
                aria-label={m.user_id === me ? "Выйти из проекта" : "Убрать из проекта"}
                title={m.user_id === me ? "Выйти из проекта" : "Убрать из проекта"}
                onClick={async () => {
                  const self = m.user_id === me;
                  const ok = await confirm({
                    title: self ? "Выйти из проекта?" : "Убрать из проекта?",
                    description: "Задачи, где человек участник, останутся у него.",
                    confirmLabel: self ? "Выйти" : "Убрать",
                  });
                  if (!ok) return;
                  await call("task_project_member_remove", {
                    p_project: project.id,
                    p_user: m.user_id,
                  });
                  if (self && project.visibility === "closed") void navigate({ to: "/tasks" });
                }}
              >
                <UserMinus className="size-4" />
              </Button>
            )}
          </div>
        ))}
      </div>
      {confirmDialog}
    </div>
  );
}

function DangerZone({ project }: { project: ProjectFull }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { confirm, confirmDialog } = useConfirm();
  return (
    <section className="flex flex-wrap gap-2">
      <Button
        variant="outline"
        onClick={() =>
          void taskAction(qc, "task_project_archive", {
            p_project: project.id,
            p_archived: !project.archived_at,
          })
            .then(() =>
              toast.success(project.archived_at ? "Проект возвращён из архива" : "Проект в архиве"),
            )
            .catch((e) => toast.error(taskErrorText(e)))
        }
      >
        {project.archived_at ? "Вернуть из архива" : "В архив"}
      </Button>
      {project.my_role === "owner" && (
        <Button
          variant="ghost"
          className="text-destructive hover:text-destructive"
          onClick={async () => {
            const ok = await confirm({
              title: `Удалить проект «${project.title}»?`,
              description:
                "Удалятся все задачи проекта — с файлами, чек-листами, историей и обсуждениями, — шаблоны, регулярные задачи и чат проекта, у всех. Вернуть нельзя. Чтобы сохранить задачи, отправьте проект в архив.",
              confirmLabel: "Удалить проект",
            });
            if (!ok) return;
            try {
              await taskAction(qc, "task_project_delete", { p_project: project.id });
              void invalidateTasks(qc);
              void qc.invalidateQueries({ queryKey: ["chat_list"] });
              void navigate({ to: "/tasks" });
            } catch (e) {
              toast.error(taskErrorText(e));
            }
          }}
        >
          Удалить проект
        </Button>
      )}
      {confirmDialog}
    </section>
  );
}
