/**
 * Этап 2 задач (TASKS_CHATS_PLAN.md): подзадачи (1.10), результат (1.20) и
 * откуда задача — родительская и сообщение чата (1.18). Части карточки
 * задачи (`task-card.tsx`); проверки прав — у базы.
 */
import { useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { CornerLeftUp, MessageSquareText, Plus, Repeat, Unlink } from "lucide-react";
import { toast } from "sonner";

import { NewTaskDialog } from "@/components/tasks/task-form";
import {
  DeadlineText,
  PersonLine,
  TASK_FIELD,
  TASK_SECTION,
  TaskStatusChip,
  UrgentMark,
} from "@/components/tasks/task-bits";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { formatDateTime } from "@/lib/format";
import { taskErrorText, updateTask } from "@/lib/tasks/data";
import { plural } from "@/lib/tasks/logic";
import type { TaskBrief, TaskFull } from "@/lib/tasks/types";
import { usePeople } from "@/lib/chats/people";
import { cn } from "@/lib/utils";
import { TaskLink } from "@/components/tasks/task-link";

const closed = (s: TaskBrief["status"]) => s === "done" || s === "cancelled";

/** «Подзадача к #N» и «Из сообщения в чате» — под названием. */
export function TaskOrigin({ task, canEdit }: { task: TaskFull; canEdit: boolean }) {
  const qc = useQueryClient();
  const parent = task.parent;
  if (!parent && !task.source && !task.recurrence_id) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
      {task.recurrence_id && (
        <span
          className="inline-flex items-center gap-1.5"
          title="Задачу поставила регулярная задача — по расписанию"
        >
          <Repeat className="size-4 shrink-0" />
          Регулярная задача
        </span>
      )}
      {parent && (
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <CornerLeftUp className="size-4 shrink-0" />
          Подзадача к
          {"hidden" in parent ? (
            <span title="Эта задача вам не видна">задаче, которая вам не видна</span>
          ) : (
            <TaskLink
              number={parent.number}
              className="min-w-0 truncate font-medium text-foreground hover:underline"
            >
              {parent.title}
            </TaskLink>
          )}
          {canEdit && (
            <button
              type="button"
              className="rounded p-0.5 hover:bg-muted hover:text-foreground"
              title="Отвязать от родительской задачи"
              aria-label="Отвязать от родительской задачи"
              onClick={() =>
                void updateTask(qc, task, { parent_id: null }).catch((e) =>
                  toast.error(taskErrorText(e)),
                )
              }
            >
              <Unlink className="size-3.5" />
            </button>
          )}
        </span>
      )}
      {task.source && (
        <Link
          to="/chats/$chatId"
          params={{ chatId: task.source.chat_id }}
          search={{ m: task.source.seq }}
          className="inline-flex items-center gap-1.5 hover:text-foreground hover:underline"
        >
          <MessageSquareText className="size-4" /> Из сообщения в чате
        </Link>
      )}
    </div>
  );
}

/** Подзадачи: список видимых, счётчик, «Добавить подзадачу». */
export function TaskSubtasks({ task, tz }: { task: TaskFull; tz: string }) {
  const [adding, setAdding] = useState(false);
  const hidden = Math.max(0, task.subtasks_total - task.subtasks.length);
  return (
    <section className={cn(TASK_SECTION, "space-y-3")}>
      <div className="flex items-center gap-2">
        <h3 className="font-semibold">Подзадачи</h3>
        {task.subtasks_total > 0 && (
          <span className="text-sm text-muted-foreground">
            {task.subtasks_done} из {task.subtasks_total}
          </span>
        )}
      </div>
      {task.subtasks.length > 0 ? (
        <ul className="divide-y rounded-lg border bg-background">
          {task.subtasks.map((s) => (
            <li key={s.id}>
              <TaskLink
                number={s.number}
                className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm hover:bg-muted/50"
              >
                <span
                  className={cn(
                    "min-w-0 flex-1 truncate",
                    closed(s.status) && "text-muted-foreground line-through",
                  )}
                >
                  {s.title}
                </span>
                {s.urgent && !closed(s.status) && <UrgentMark />}
                <TaskStatusChip status={s.status} />
                <DeadlineText task={s} tz={tz} className="shrink-0 text-xs" />
                <PersonLine id={s.assignee_id} size="xs" className="max-w-40 shrink-0" />
              </TaskLink>
            </li>
          ))}
        </ul>
      ) : null}
      {hidden > 0 && (
        <p className="text-xs text-muted-foreground">
          Ещё {hidden} {plural(hidden, "подзадача", "подзадачи", "подзадач")} — видны только их
          участникам
        </p>
      )}
      <button
        type="button"
        className={cn(TASK_FIELD, "flex items-center gap-2 text-muted-foreground")}
        onClick={() => setAdding(true)}
      >
        <Plus className="size-4" />
        {task.subtasks.length || hidden
          ? "Добавить подзадачу"
          : "Добавить подзадачу — разбейте задачу на шаги с исполнителями и сроками"}
      </button>
      <NewTaskDialog
        open={adding}
        onClose={() => setAdding(false)}
        parent={task}
        initialProject={task.project_id ?? undefined}
        onCreated={() => undefined}
      />
    </section>
  );
}

/** Результат: текст, кто и когда; «Написать» — исполнителям и постановщику. */
export function TaskResult({
  task,
  canWrite,
  doer,
  onSave,
}: {
  task: TaskFull;
  canWrite: boolean;
  /** Исполнитель или соисполнитель — ему блок виден и без результата. */
  doer: boolean;
  onSave: (text: string) => Promise<void>;
}) {
  const { name } = usePeople();
  const [edit, setEdit] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const open = task.status !== "done" && task.status !== "cancelled";
  if (!task.result && !task.result_required && !(doer && open)) return null;
  const writable = canWrite && task.status !== "cancelled";
  const save = async () => {
    if (edit === null || saving) return;
    const text = edit.trim();
    if (text === (task.result?.text ?? "")) {
      setEdit(null);
      return;
    }
    setSaving(true);
    try {
      await onSave(text);
      setEdit(null);
    } catch {
      // Ошибку показал onSave; набранное остаётся в поле.
    } finally {
      setSaving(false);
    }
  };
  return (
    <section className={cn(TASK_SECTION, "space-y-3")}>
      <div className="flex items-center gap-2">
        <h3 className="font-semibold">Результат</h3>
        {task.result_required && !task.result && (
          <span className="text-sm text-amber-700 dark:text-amber-400">нужен для завершения</span>
        )}
      </div>
      {edit !== null ? (
        <div className="space-y-2">
          <Textarea
            autoFocus
            rows={4}
            value={edit}
            maxLength={10000}
            aria-label="Результат"
            placeholder="Что сделано: итог, ссылки, цифры"
            onChange={(e) => setEdit(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setEdit(null);
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void save();
            }}
          />
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setEdit(null)}>
              Отмена
            </Button>
            <Button size="sm" disabled={saving} onClick={() => void save()}>
              Сохранить
            </Button>
          </div>
        </div>
      ) : task.result ? (
        <ResultBox
          clickable={writable}
          onClick={() => setEdit(task.result?.text ?? "")}
          className="space-y-1 border-emerald-600/30 bg-emerald-50/60 px-4 py-3 dark:bg-emerald-950/20"
        >
          <p className="text-sm break-words whitespace-pre-wrap">{task.result.text}</p>
          <p className="text-xs text-muted-foreground">
            {task.result.by ? name(task.result.by) : "—"} · {formatDateTime(task.result.at)}
          </p>
        </ResultBox>
      ) : writable ? (
        <button
          type="button"
          className={cn(TASK_FIELD, "cursor-text text-muted-foreground")}
          onClick={() => setEdit("")}
        >
          {task.result_required
            ? "Напишите, что сделано, — без этого задачу не завершить"
            : "Что сделано: итог, ссылки, цифры — постановщик увидит в карточке"}
        </button>
      ) : (
        <p className="text-sm text-muted-foreground">Результата пока нет</p>
      )}
    </section>
  );
}

function ResultBox({
  clickable,
  onClick,
  className,
  children,
}: {
  clickable: boolean;
  onClick: () => void;
  className: string;
  children: ReactNode;
}) {
  if (!clickable) return <div className={cn("rounded-lg border", className)}>{children}</div>;
  return (
    <button
      type="button"
      title="Изменить результат"
      className={cn(
        "block w-full cursor-text rounded-lg border text-left transition-colors hover:border-emerald-600/60 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none",
        className,
      )}
      onClick={onClick}
    >
      {children}
    </button>
  );
}
