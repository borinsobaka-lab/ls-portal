/**
 * Таблица задач (список «Задач», задачи проекта, «Подчинённые») и карточка
 * задачи панелью справа. Задачи одной постановки «отдельно каждому» —
 * строкой-сводкой (раскрывается). Нажатие на заголовок столбца сортирует
 * список (решение владельца 2026-12-24): порядок считает база — список
 * приходит страницами, — здесь только стрелки и просьба сменить порядок.
 */
import { Fragment, memo, useCallback, useMemo, useState, type ReactNode } from "react";
import {
  ChevronDown,
  ChevronRight,
  CornerLeftUp,
  FileText,
  ListChecks,
  ListTodo,
  MessageSquare,
  Repeat,
} from "lucide-react";

import { TableSkeletonRows } from "@/components/skeletons";
import { TaskTagsLine } from "@/components/tasks/task-tags";
import {
  DeadlineText,
  NewCommentsBadge,
  PersonLine,
  ProjectTag,
  TaskStatusChip,
  UrgentMark,
} from "@/components/tasks/task-bits";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { usePeople } from "@/lib/chats/people";
import {
  assigneeOf,
  batchText,
  creatorOf,
  freshComments,
  groupTasks,
  isOverdue,
} from "@/lib/tasks/logic";
import type { TableSort } from "@/lib/table-sort";
import type { TaskSelection } from "@/lib/tasks/selection";
import { minuteNow, useStableCallback } from "@/lib/tasks/stable";
import type { TaskGroupBy, TaskRow } from "@/lib/tasks/types";
import { cn } from "@/lib/utils";

export function TaskTable({
  rows,
  isPending,
  tz,
  active,
  onOpen,
  groupBatches = false,
  showProject = true,
  showAssignee = true,
  showCreator = true,
  selection,
  groupBy,
  sort,
  onSort,
  empty,
  footer,
}: {
  rows: TaskRow[];
  isPending: boolean;
  tz: string;
  active: number | undefined;
  onOpen: (n: number) => void;
  groupBatches?: boolean;
  showProject?: boolean;
  /** «Делаю»: исполнитель в каждой строке — вы, колонка не нужна. */
  showAssignee?: boolean;
  /** «Поручил»: постановщик в каждой строке — вы. */
  showCreator?: boolean;
  /** Выбор строк для массовых действий — колонка с галочками. */
  selection?: TaskSelection;
  /** Строки группами с заголовком и числом задач; группа сворачивается. */
  groupBy?: TaskGroupBy;
  /** По какому столбцу отсортированы строки (`taskColumnSort`). */
  sort: TableSort;
  /** Нажали на заголовок столбца (`toggleTaskSort`). */
  onSort: (key: string) => void;
  empty: string;
  footer?: ReactNode;
}) {
  const columns = 3 + (showAssignee ? 1 : 0) + (showCreator ? 1 : 0) + (selection ? 1 : 0);
  const picked = selection ? rows.filter((r) => selection.ids.has(r.id)).length : 0;
  const { name } = usePeople();
  const [closed, setClosed] = useState<Set<string>>(new Set());
  // «Сейчас» — до минуты: группы по сроку не пересчитываются на каждую отрисовку.
  const minute = minuteNow();
  const groups = useMemo(
    () => (groupBy ? groupTasks(rows, groupBy, { now: new Date(minute), tz, name }) : null),
    [rows, groupBy, tz, name, minute],
  );
  // Постоянные ссылки: строка (React.memo) перерисовывается, только когда изменилась сама.
  const open = useStableCallback(onOpen);
  const toggle = useStableCallback((ids: string[], on: boolean) => selection?.toggle(ids, on));
  const lines = (list: TaskRow[]) => (
    <Rows
      rows={list}
      tz={tz}
      active={active}
      onOpen={open}
      // У сводки «отдельно каждому» нет одного исполнителя и статуса: при
      // сортировке по ним каждая задача стоит на своём месте.
      groupBatches={groupBatches && sort?.key !== "assignee" && sort?.key !== "status"}
      showProject={showProject && groupBy !== "project"}
      showAssignee={showAssignee}
      showCreator={showCreator}
      selected={selection?.ids}
      onToggle={toggle}
    />
  );
  const head = (key: string) => ({
    sortDir: sort?.key === key ? sort.dir : null,
    onSort: () => onSort(key),
  });
  return (
    <div className="rounded-lg border bg-background">
      <Table>
        <TableHeader>
          <TableRow>
            {selection && (
              <TableHead className="w-10">
                <Checkbox
                  aria-label="Выбрать все задачи на странице"
                  disabled={rows.length === 0}
                  checked={
                    rows.length > 0 && picked === rows.length
                      ? true
                      : picked > 0
                        ? "indeterminate"
                        : false
                  }
                  onCheckedChange={(v) =>
                    selection.toggle(
                      rows.map((r) => r.id),
                      v === true,
                    )
                  }
                />
              </TableHead>
            )}
            <TableHead className="min-w-64" {...head("title")}>
              Задача
            </TableHead>
            <TableHead className="w-40" {...head("deadline")}>
              Срок
            </TableHead>
            {showAssignee && (
              <TableHead className="w-44" {...head("assignee")}>
                Исполнитель
              </TableHead>
            )}
            {showCreator && (
              <TableHead className="w-44" {...head("creator")}>
                Постановщик
              </TableHead>
            )}
            <TableHead className="w-32" {...head("status")}>
              Статус
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {isPending ? (
            <TableSkeletonRows rows={8} columns={columns} />
          ) : rows.length === 0 ? (
            <TableRow>
              <TableCell colSpan={columns} className="py-12 text-center text-muted-foreground">
                {empty}
              </TableCell>
            </TableRow>
          ) : !groups ? (
            lines(rows)
          ) : (
            groups.map((g) => {
              const open = !closed.has(g.key);
              const Chevron = open ? ChevronDown : ChevronRight;
              return (
                <Fragment key={g.key}>
                  <TableRow
                    className="cursor-pointer bg-muted/50 hover:bg-muted"
                    aria-expanded={open}
                    onClick={() =>
                      setClosed((s) => {
                        const n = new Set(s);
                        if (n.has(g.key)) n.delete(g.key);
                        else n.add(g.key);
                        return n;
                      })
                    }
                  >
                    <TableCell colSpan={columns} className="py-2">
                      <span className="flex items-center gap-2 text-sm font-semibold">
                        <Chevron className="size-4 text-muted-foreground" />
                        {groupBy === "project" && (
                          <span
                            className="size-2.5 rounded-full"
                            style={{ background: g.color ?? "var(--muted-foreground)" }}
                          />
                        )}
                        {g.title}
                        <span className="font-normal text-muted-foreground tabular-nums">
                          {g.rows.length}
                        </span>
                      </span>
                    </TableCell>
                  </TableRow>
                  {open && lines(g.rows)}
                </Fragment>
              );
            })
          )}
        </TableBody>
      </Table>
      {footer}
    </div>
  );
}

/** Доска показала не всё: задач больше, чем она грузит. */
export function BoardLimitNote({ shown }: { shown: number }) {
  return (
    <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
      Показаны первые {shown} задач — их больше. Сузьте выбор фильтрами или откройте список.
    </p>
  );
}

type Item = { kind: "task"; task: TaskRow } | { kind: "batch"; id: string; tasks: TaskRow[] };

function Rows({
  rows,
  tz,
  active,
  onOpen,
  groupBatches,
  showProject,
  showAssignee,
  showCreator,
  selected,
  onToggle,
}: {
  rows: TaskRow[];
  tz: string;
  active: number | undefined;
  onOpen: (n: number) => void;
  groupBatches: boolean;
  showProject: boolean;
  showAssignee: boolean;
  showCreator: boolean;
  /** Отмеченные строки; нет — колонки с галочками нет. */
  selected?: ReadonlySet<string>;
  onToggle: (ids: string[], on: boolean) => void;
}) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const toggleBatch = useCallback(
    (id: string) =>
      setOpen((s) => {
        const n = new Set(s);
        if (n.has(id)) n.delete(id);
        else n.add(id);
        return n;
      }),
    [],
  );
  const items = useMemo(() => {
    if (!groupBatches) return rows.map((task): Item => ({ kind: "task", task }));
    const count = new Map<string, number>();
    for (const r of rows)
      if (r.batch_id && r.my_roles.includes("creator"))
        count.set(r.batch_id, (count.get(r.batch_id) ?? 0) + 1);
    const out: Item[] = [];
    const seen = new Set<string>();
    for (const r of rows) {
      if (r.batch_id && (count.get(r.batch_id) ?? 0) > 1) {
        if (seen.has(r.batch_id)) continue;
        seen.add(r.batch_id);
        out.push({
          kind: "batch",
          id: r.batch_id,
          tasks: rows.filter((x) => x.batch_id === r.batch_id),
        });
      } else out.push({ kind: "task", task: r });
    }
    return out;
  }, [rows, groupBatches]);

  return (
    <>
      {items.map((it) =>
        it.kind === "task" ? (
          <TaskLine
            key={it.task.id}
            task={it.task}
            tz={tz}
            active={active === it.task.number}
            onOpen={onOpen}
            showProject={showProject}
            showAssignee={showAssignee}
            showCreator={showCreator}
            selectable={!!selected}
            checked={!!selected?.has(it.task.id)}
            onToggle={onToggle}
          />
        ) : (
          <BatchLines
            key={it.id}
            id={it.id}
            tasks={it.tasks}
            tz={tz}
            open={open.has(it.id)}
            onToggleOpen={toggleBatch}
            active={active}
            onOpen={onOpen}
            showAssignee={showAssignee}
            showCreator={showCreator}
            selected={selected}
            onToggle={onToggle}
          />
        ),
      )}
    </>
  );
}

/**
 * Строка задачи. В списке до 500 строк: галочка у одной или открытая карточка
 * не должны перерисовывать остальные — пропсы только простые значения,
 * строка задачи (ссылка прежняя, пока задача не изменилась) и постоянные
 * обработчики.
 */
const TaskLine = memo(function TaskLine({
  task,
  tz,
  active,
  onOpen,
  nested,
  showProject = true,
  showAssignee = true,
  showCreator = true,
  selectable,
  checked,
  onToggle,
}: {
  task: TaskRow;
  tz: string;
  active: boolean;
  onOpen: (n: number) => void;
  nested?: boolean;
  showProject?: boolean;
  showAssignee?: boolean;
  showCreator?: boolean;
  selectable: boolean;
  checked: boolean;
  onToggle: (ids: string[], on: boolean) => void;
}) {
  const late = isOverdue(task);
  const fresh = freshComments(task);
  return (
    <TableRow
      className={cn(
        "cursor-pointer",
        nested && "bg-muted/30",
        late && "bg-destructive/5",
        (active || checked) && "bg-selected/8",
      )}
      onClick={() => onOpen(task.number)}
    >
      {selectable && (
        <TableCell onClick={(e) => e.stopPropagation()}>
          <Checkbox
            aria-label={`Выбрать задачу «${task.title}»`}
            checked={checked}
            onCheckedChange={(v) => onToggle([task.id], v === true)}
          />
        </TableCell>
      )}
      <TableCell>
        <TaskTagsLine tags={task.tags} className={cn("mb-1", nested && "pl-4")} />
        <div className={cn("flex items-center gap-2 max-md:flex-wrap", nested && "pl-4")}>
          {task.unseen && (
            <span
              aria-label="Есть новое"
              title="Есть новое"
              className="size-2 shrink-0 rounded-full bg-chat-accent"
            />
          )}
          <span
            className={cn(
              "min-w-0 font-medium break-words",
              (task.status === "done" || task.status === "cancelled") &&
                "text-muted-foreground line-through",
            )}
          >
            {task.title}
          </span>
          {task.urgent && <UrgentMark className="shrink-0" />}
        </div>
        {(task.check_total > 0 ||
          task.files_count > 0 ||
          (task.comments_count ?? 0) > 0 ||
          task.subtasks_total > 0 ||
          task.parent_number != null ||
          task.recurrence_id != null ||
          (showProject && task.project)) && (
          <div
            className={cn(
              "mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground",
              nested && "pl-4",
            )}
          >
            {showProject && task.project && <ProjectTag project={task.project} />}
            {task.recurrence_id != null && (
              <span
                className="inline-flex items-center gap-1"
                title="Поставлена регулярной задачей"
              >
                <Repeat className="size-3.5" />
                Регулярная
              </span>
            )}
            {task.parent_number != null && (
              <span className="inline-flex items-center gap-1" title="Подзадача">
                <CornerLeftUp className="size-3.5" />
                Подзадача
              </span>
            )}
            {task.subtasks_total > 0 && (
              <span className="inline-flex items-center gap-1" title="Подзадачи: готово из всех">
                <ListTodo className="size-3.5" />
                Подзадачи {task.subtasks_done}/{task.subtasks_total}
              </span>
            )}
            {task.check_total > 0 && (
              <span
                className="inline-flex items-center gap-1"
                title="Чек-лист: отмечено пунктов из всех"
              >
                <ListChecks className="size-3.5" />
                Чек-лист {task.check_done}/{task.check_total}
              </span>
            )}
            {task.files_count > 0 && (
              <span className="inline-flex items-center gap-1" title="Файлы">
                <FileText className="size-3.5" />
                {task.files_count}
              </span>
            )}
            {fresh > 0 ? (
              <NewCommentsBadge count={fresh} />
            ) : (
              (task.comments_count ?? 0) > 0 && (
                <span className="inline-flex items-center gap-1" title="Комментарии">
                  <MessageSquare className="size-3.5" />
                  {task.comments_count}
                </span>
              )
            )}
          </div>
        )}
      </TableCell>
      <TableCell>
        <DeadlineText task={task} tz={tz} />
        {late && <div className="text-xs font-medium text-destructive">Просрочена</div>}
      </TableCell>
      {showAssignee && (
        <TableCell>
          <PersonLine id={assigneeOf(task)} />
        </TableCell>
      )}
      {showCreator && (
        <TableCell>
          <PersonLine id={creatorOf(task)} />
        </TableCell>
      )}
      <TableCell>
        <TaskStatusChip status={task.status} />
      </TableCell>
    </TableRow>
  );
});

function BatchLines({
  id,
  tasks,
  tz,
  open,
  onToggleOpen,
  active,
  onOpen,
  showAssignee,
  showCreator,
  selected,
  onToggle,
}: {
  id: string;
  tasks: TaskRow[];
  tz: string;
  open: boolean;
  onToggleOpen: (id: string) => void;
  active: number | undefined;
  onOpen: (n: number) => void;
  showAssignee: boolean;
  showCreator: boolean;
  selected?: ReadonlySet<string>;
  onToggle: (ids: string[], on: boolean) => void;
}) {
  const first = tasks[0];
  const Chevron = open ? ChevronDown : ChevronRight;
  const picked = selected ? tasks.filter((t) => selected.has(t.id)).length : 0;
  const lateCount = tasks.filter((t) => isOverdue(t)).length;
  return (
    <>
      <TableRow className="cursor-pointer" onClick={() => onToggleOpen(id)}>
        {selected && (
          <TableCell onClick={(e) => e.stopPropagation()}>
            <Checkbox
              aria-label={`Выбрать все задачи постановки «${first.title}»`}
              checked={picked === tasks.length ? true : picked > 0 ? "indeterminate" : false}
              onCheckedChange={(v) =>
                onToggle(
                  tasks.map((t) => t.id),
                  v === true,
                )
              }
            />
          </TableCell>
        )}
        <TableCell>
          <div className="flex items-start gap-2">
            <Chevron className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <div className="min-w-0">
              <div className="font-medium break-words">{first.title}</div>
              <div className="text-xs text-muted-foreground">
                {first.batch ? batchText(first.batch) : `${tasks.length} задач`} · отдельно каждому
                {showAssignee ? "" : ` · ${tasks.length} исполнителей`}
              </div>
              <NewCommentsBadge
                className="mt-1"
                count={tasks.reduce((n, t) => n + freshComments(t), 0)}
              />
            </div>
          </div>
        </TableCell>
        <TableCell>
          <DeadlineText task={first} tz={tz} />
          {lateCount > 0 && (
            <div className="text-xs font-medium text-destructive">Просрочено: {lateCount}</div>
          )}
        </TableCell>
        {showAssignee && (
          <TableCell className="text-muted-foreground">{tasks.length} исполнителей</TableCell>
        )}
        {showCreator && (
          <TableCell>
            <PersonLine id={creatorOf(first)} />
          </TableCell>
        )}
        <TableCell />
      </TableRow>
      {open &&
        tasks.map((t) => (
          <TaskLine
            key={t.id}
            task={t}
            tz={tz}
            active={active === t.number}
            onOpen={onOpen}
            nested
            showAssignee={showAssignee}
            showCreator={showCreator}
            selectable={!!selected}
            checked={!!selected?.has(t.id)}
            onToggle={onToggle}
          />
        ))}
    </>
  );
}
