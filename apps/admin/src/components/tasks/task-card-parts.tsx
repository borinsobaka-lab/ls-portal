/**
 * Части карточки задачи (task-card.tsx): стадия проекта, поле «Статус»,
 * хлебные крошки, «Передать», «Наблюдать», напоминания и окно с вопросом (причина,
 * результат).
 */
import { useState, type CSSProperties, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeftRight,
  Bell,
  Check,
  ChevronRight,
  Columns3,
  Eye,
  EyeOff,
  Loader2,
  Target,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";

import { PeopleDialog } from "@/components/people/people-dialog";
import { ProjectTag, PropRow, TaskStatusChip } from "@/components/tasks/task-bits";
import { TaskLink } from "@/components/tasks/task-link";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogForm,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FormField } from "@/components/ui/form-field";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { STATUS_TONE_CLASS } from "@/components/ui/status-chip-styles";
import { Textarea } from "@/components/ui/textarea";
import { remindRequired } from "@/lib/required-fields";
import { DONE_COLOR, stageColorHex } from "@/lib/tasks/board";
import { projectQuery, taskAction, taskErrorText } from "@/lib/tasks/data";
import {
  assigneeOf,
  formatMoment,
  REMINDER_OPTIONS,
  STATUS_LABEL,
  STATUS_TONE,
  statusOptions,
  statusSteps,
  taskCrumbs,
  taskPerms,
  type StatusAction,
} from "@/lib/tasks/logic";
import { closeTaskWindow } from "@/lib/tasks/task-window";
import type { TaskFull } from "@/lib/tasks/types";
import { cn } from "@/lib/utils";

export type Ask = {
  title: string;
  description: string;
  label: string;
  required: boolean;
  confirm: string;
  /** Текст в поле сразу (правка результата). */
  initial?: string;
  rows?: number;
  run: (text: string) => Promise<void>;
};

export function StageField({ task, canMove }: { task: TaskFull; canMove: boolean }) {
  const qc = useQueryClient();
  const member = task.my_roles.includes("project") || task.my_roles.includes("manager");
  const { data: project } = useQuery({ ...projectQuery(task.project_id ?? ""), enabled: member });
  if (!project) return null;
  const stage = project.stages.find((s) => s.id === task.stage_id) ?? project.stages[0];
  return (
    <PropRow icon={Columns3} label="Стадия">
      {canMove || project.can_manage ? (
        <Select
          value={stage?.id}
          onValueChange={(v) =>
            void taskAction(qc, "task_set_stage", { p_task: task.id, p_stage: v }).catch((e) =>
              toast.error(taskErrorText(e)),
            )
          }
        >
          <SelectTrigger aria-label="Стадия проекта" fieldSize="sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {project.stages.map((s) => (
              <SelectItem key={s.id} value={s.id}>
                {s.title}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : (
        <span className="text-sm">{stage?.title ?? "—"}</span>
      )}
    </PropRow>
  );
}

/**
 * Поле «Статус» — первое в свойствах карточки (решение владельца 2026-12-25,
 * по образцу ClickUp; раньше — список и кнопки в шапке): название статуса на
 * его цвете — нажатие открывает список доступных (`statusOptions`), стрелка —
 * следующий статус, галочка — сразу готово (`statusSteps`).
 */
export function StatusField({
  task,
  perms,
  onAction,
  disabled,
}: {
  task: TaskFull;
  perms: ReturnType<typeof taskPerms>;
  onAction: (a: StatusAction) => void;
  disabled?: boolean;
}) {
  const options = statusOptions(task, perms);
  const { next, done } = statusSteps(task, perms);
  const name = "h-full px-3 text-sm font-semibold whitespace-nowrap";
  const doneTitle = !done
    ? ""
    : done.status === "review"
      ? "Готово — отправить на проверку"
      : done.action === "accept"
        ? "Принять работу — задача завершена"
        : "Готово — завершить задачу";
  return (
    <PropRow icon={Target} label="Статус">
      <div className="flex items-center gap-2">
        <span
          className={cn(
            "inline-flex h-8 items-stretch overflow-hidden rounded-md max-md:h-9",
            STATUS_TONE_CLASS[STATUS_TONE[task.status]],
          )}
        >
          {options.length < 2 ? (
            <span className={cn(name, "inline-flex items-center")}>
              {STATUS_LABEL[task.status]}
            </span>
          ) : (
            <Select
              value={task.status}
              disabled={disabled}
              onValueChange={(v) => {
                const o = options.find((x) => x.status === v);
                if (o?.action) onAction(o.action);
              }}
            >
              <SelectTrigger
                aria-label="Статус задачи"
                title="Выбрать статус"
                className={cn(
                  name,
                  "w-auto rounded-none border-0 bg-transparent text-inherit shadow-none hover:bg-black/5 focus-visible:bg-black/5 focus-visible:ring-2 focus-visible:ring-inset max-md:h-full dark:hover:bg-white/10 [&>svg]:hidden",
                )}
              >
                <SelectValue>{STATUS_LABEL[task.status]}</SelectValue>
              </SelectTrigger>
              <SelectContent align="start">
                {options.map((o) => (
                  <SelectItem key={o.status} value={o.status}>
                    <span className="flex items-center gap-2">
                      <TaskStatusChip status={o.status} />
                      {o.action === "return" && (
                        <span className="text-xs text-muted-foreground">
                          {task.status === "review" ? "вернуть на доработку" : "вернуть в работу"}
                        </span>
                      )}
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {next && (
            <button
              type="button"
              disabled={disabled}
              title={`Дальше: «${STATUS_LABEL[next.status]}»`}
              aria-label={`Перевести в следующий статус: «${STATUS_LABEL[next.status]}»`}
              className="flex w-8 items-center justify-center border-l border-current/20 transition-colors hover:bg-black/5 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none focus-visible:ring-inset disabled:opacity-50 max-md:w-10 dark:hover:bg-white/10"
              onClick={() => onAction(next.action)}
            >
              <ChevronRight className="size-4" />
            </button>
          )}
        </span>
        {done && (
          <button
            type="button"
            disabled={disabled}
            title={doneTitle}
            aria-label={doneTitle}
            // Зелёный — тот же, что у этапа «Готово» на досках.
            style={{ "--done": stageColorHex(DONE_COLOR) } as CSSProperties}
            className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-foreground transition-colors hover:bg-(--done) hover:text-white focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none disabled:opacity-50 max-md:h-9 max-md:w-10"
            onClick={() => onAction(done.action)}
          >
            <Check className="size-4" />
          </button>
        )}
      </div>
    </PropRow>
  );
}

/**
 * Хлебные крошки в шапке карточки (решение владельца 2026-12-25): проект →
 * родительские задачи → эта (`taskCrumbs`). Нет ни проекта, ни родительской —
 * ничего. На телефоне само название не повторяем: оно сразу под шапкой.
 */
export function TaskCrumbs({ task }: { task: TaskFull }) {
  const { project, ancestors } = taskCrumbs(task);
  if (!project && ancestors.length === 0) return null;
  const crumbs: { key: string; node: ReactNode }[] = [];
  if (project)
    crumbs.push({
      key: "project",
      node: (
        <Link
          to="/tasks/projects/$projectId"
          params={{ projectId: project.id }}
          title={`Проект «${project.title}»`}
          className="flex min-w-0 hover:text-foreground hover:underline"
          // Окно поверх страницы этого же проекта переход не закроет.
          onClick={(e) => {
            if (!e.metaKey && !e.ctrlKey && !e.shiftKey) closeTaskWindow();
          }}
        >
          <ProjectTag project={project} />
        </Link>
      ),
    });
  ancestors.forEach((a, i) =>
    crumbs.push(
      "hidden" in a
        ? {
            key: `hidden-${i}`,
            node: <span title="Эта задача вам не видна">Скрытая задача</span>,
          }
        : {
            key: a.id,
            node: (
              <TaskLink
                number={a.number}
                title={a.title}
                className="min-w-0 truncate hover:text-foreground hover:underline"
              >
                {a.title}
              </TaskLink>
            ),
          },
    ),
  );
  return (
    <nav aria-label="Где находится задача" className="min-w-0">
      <ol className="flex min-w-0 flex-wrap items-center gap-y-1 text-sm text-muted-foreground">
        {crumbs.map((c, i) => (
          <li key={c.key} className="flex max-w-64 min-w-0 items-center">
            {c.node}
            {/* Последняя перед названием: на телефоне названия в крошках нет. */}
            <CrumbSeparator className={i === crumbs.length - 1 ? "max-md:hidden" : undefined} />
          </li>
        ))}
        <li className="flex max-w-80 min-w-0 items-center max-md:hidden" aria-current="page">
          <span className="truncate font-medium text-foreground" title={task.title}>
            {task.title}
          </span>
        </li>
      </ol>
    </nav>
  );
}

function CrumbSeparator({ className }: { className?: string }) {
  return (
    <span aria-hidden="true" className={cn("px-1.5 text-muted-foreground/60", className)}>
      /
    </span>
  );
}

export function DelegateButton({ task }: { task: TaskFull }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        <ArrowLeftRight className="size-4" /> Передать
      </Button>
      <PeopleDialog
        open={open}
        onClose={() => setOpen(false)}
        single
        reach="task"
        title="Передать задачу"
        description="Новый исполнитель получит задачу, вы останетесь наблюдателем."
        exclude={[assigneeOf(task) ?? ""]}
        onSubmit={([uid]) => {
          setOpen(false);
          void taskAction(qc, "task_delegate", { p_task: task.id, p_user: uid, p_reason: null })
            .then(() => toast.success("Задача передана"))
            .catch((e) => toast.error(taskErrorText(e)));
        }}
      />
    </>
  );
}

export function WatchButton({ task, me }: { task: TaskFull; me: string }) {
  const qc = useQueryClient();
  const watching = task.members.some((m) => m.user_id === me && m.role === "watcher");
  const other = task.members.some((m) => m.user_id === me && m.role !== "watcher");
  if (other) return null;
  return (
    <Button
      variant="outline"
      size="sm"
      onClick={() =>
        void taskAction(qc, "task_watch", { p_task: task.id, p_on: !watching }).catch((e) =>
          toast.error(taskErrorText(e)),
        )
      }
    >
      {watching ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
      {watching ? "Перестать наблюдать" : "Наблюдать"}
    </Button>
  );
}

export function Reminders({ task, tz }: { task: TaskFull; tz: string }) {
  const qc = useQueryClient();
  const [value, setValue] = useState("");
  const options = REMINDER_OPTIONS.filter((o) => o.value !== "none");
  const add = (v: string) => {
    setValue("");
    if (!task.deadline) {
      toast.info("Напоминание по сроку — сначала поставьте срок");
      return;
    }
    void taskAction(qc, "task_reminder_set", {
      p_task: task.id,
      p_remind_at: v === "0" ? task.deadline : null,
      p_before_minutes: v === "0" ? null : Number(v),
    }).catch((e) => toast.error(taskErrorText(e)));
  };
  return (
    <FormField label="Напомнить мне" htmlFor={null}>
      <div className="space-y-1.5">
        {task.reminders.map((r) => (
          <div key={r.id} className="flex items-center gap-2 text-sm">
            <Bell
              className={cn(
                "size-4 shrink-0",
                r.sent_at ? "text-muted-foreground" : "text-chat-accent",
              )}
            />
            <span
              className={cn("min-w-0 flex-1", r.sent_at && "text-muted-foreground line-through")}
            >
              {formatMoment(r.remind_at, tz)}
              {r.before_minutes
                ? ` · ${REMINDER_OPTIONS.find((o) => o.value === String(r.before_minutes))?.label.toLowerCase() ?? ""}`
                : ""}
            </span>
            <button
              type="button"
              aria-label="Удалить напоминание"
              className="rounded p-0.5 text-muted-foreground hover:text-destructive"
              onClick={() =>
                void taskAction(qc, "task_reminder_delete", { p_id: r.id }).catch((e) =>
                  toast.error(taskErrorText(e)),
                )
              }
            >
              <Trash2 className="size-4" />
            </button>
          </div>
        ))}
        <Select value={value} onValueChange={add}>
          <SelectTrigger aria-label="Добавить напоминание">
            <SelectValue placeholder="+ Добавить напоминание" />
          </SelectTrigger>
          <SelectContent>
            {options.map((o) => (
              <SelectItem key={o.value} value={o.value}>
                {o.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </FormField>
  );
}

export function AskTextDialog({ ask, onClose }: { ask: Ask | null; onClose: () => void }) {
  return (
    <Dialog open={!!ask} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex flex-col gap-0 p-0 sm:max-w-md">
        {ask && <AskTextForm key={ask.title} ask={ask} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  );
}

function AskTextForm({ ask, onClose }: { ask: Ask; onClose: () => void }) {
  const [text, setText] = useState(ask.initial ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <DialogForm
      confirmClose={false}
      onSubmit={async (form) => {
        if (ask.required && !text.trim()) {
          setError("Напишите пару слов");
          return remindRequired(form, [ask.label]);
        }
        setBusy(true);
        try {
          await ask.run(text.trim());
          onClose();
        } catch {
          // тост уже показан
        } finally {
          setBusy(false);
        }
      }}
    >
      <DialogHeader>
        <DialogTitle>{ask.title}</DialogTitle>
        <DialogDescription>{ask.description}</DialogDescription>
      </DialogHeader>
      <DialogBody>
        <FormField label={ask.label} required={ask.required} optional={!ask.required} error={error}>
          <Textarea
            autoFocus
            rows={ask.rows ?? 3}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setError(null);
            }}
          />
        </FormField>
      </DialogBody>
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          <X className="size-4" /> Отмена
        </Button>
        <Button type="submit" disabled={busy}>
          {busy && <Loader2 className="size-4 animate-spin" />}
          {ask.confirm}
        </Button>
      </DialogFooter>
    </DialogForm>
  );
}
