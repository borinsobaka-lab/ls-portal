/**
 * Части карточки задачи (task-card.tsx): стадия проекта, статус списком,
 * «Передать», «Наблюдать», напоминания и окно с вопросом (причина,
 * результат).
 */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeftRight,
  Bell,
  Check,
  Columns3,
  Eye,
  EyeOff,
  Loader2,
  Play,
  RotateCcw,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import { toast } from "sonner";

import { PeoplePicker } from "@/components/people/people-picker";
import { PropRow, TaskStatusChip } from "@/components/tasks/task-bits";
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
import { projectQuery, taskAction, taskErrorText } from "@/lib/tasks/data";
import {
  assigneeOf,
  formatMoment,
  mainActions,
  REMINDER_OPTIONS,
  STATUS_LABEL,
  STATUS_TONE,
  statusOptions,
  taskPerms,
  type StatusAction,
} from "@/lib/tasks/logic";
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
 * Статус в шапке карточки — выпадающий список (решение владельца
 * 2026-12-18): текущий статус и те, куда можно перевести задачу сейчас
 * (`statusOptions`). Главные действия — ещё и кнопками (`TaskActionButtons`).
 */
export function StatusSelect({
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
  // Крупная пилюля цвета статуса (решение владельца 2026-12-18: маленький
  // чип со стрелкой был незаметен).
  const tone = cn("inline-flex rounded-full", STATUS_TONE_CLASS[STATUS_TONE[task.status]]);
  const pill =
    "h-9 items-center gap-1.5 px-4 text-sm max-md:h-8 max-md:px-3 font-semibold whitespace-nowrap";
  if (options.length < 2)
    return <span className={cn(tone, pill)}>{STATUS_LABEL[task.status]}</span>;
  return (
    <span className={cn(tone, "transition-[filter] hover:brightness-95")}>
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
          title="Изменить статус"
          className={cn(
            pill,
            "w-auto rounded-full border-0 bg-transparent text-inherit shadow-none focus-visible:bg-transparent focus-visible:ring-2 [&>svg]:size-4 [&>svg]:opacity-80",
          )}
        >
          <SelectValue>{STATUS_LABEL[task.status]}</SelectValue>
        </SelectTrigger>
        <SelectContent align="start">
          {options.map((o) => (
            <SelectItem key={o.status} value={o.status}>
              <TaskStatusChip status={o.status} />
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </span>
  );
}

const ACTION_ICON: Partial<Record<StatusAction, typeof Check>> = {
  start: Play,
  complete: Check,
  accept: Check,
  return: Undo2,
  reopen: RotateCcw,
};

/**
 * «Начать», «Завершить» / «На проверку», «Принять», «Вернуть» — кнопками в
 * шапке карточки, на виду (решение владельца 2026-12-23: в списке статусов их
 * не находили). На телефоне — строкой во всю ширину под названием задачи:
 * в шапке они отнимали экран (решение владельца 2026-12-24).
 */
export function TaskActionButtons({
  task,
  perms,
  onAction,
  disabled,
  className,
}: {
  task: TaskFull;
  perms: ReturnType<typeof taskPerms>;
  onAction: (a: StatusAction) => void;
  disabled?: boolean;
  className?: string;
}) {
  const actions = mainActions(perms);
  if (actions.length === 0) return null;
  return (
    <div className={cn("flex items-center gap-2", className)}>
      {actions.map((a) => {
        const Icon = ACTION_ICON[a.action];
        return (
          <Button
            key={a.action}
            variant={a.primary && task.status !== "done" ? "default" : "outline"}
            disabled={disabled}
            className="max-md:flex-1"
            onClick={() => onAction(a.action)}
          >
            {Icon && <Icon className="size-4" />}
            {a.label}
          </Button>
        );
      })}
    </div>
  );
}

export function DelegateButton({ task }: { task: TaskFull }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm">
          <ArrowLeftRight className="size-4" /> Передать
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(24rem,calc(100vw-2rem))] space-y-2 p-3">
        <p className="text-sm text-muted-foreground">
          Новый исполнитель получит задачу, вы останетесь наблюдателем.
        </p>
        <PeoplePicker
          single
          selected={[]}
          exclude={[assigneeOf(task) ?? ""]}
          onToggle={(uid) => {
            setOpen(false);
            void taskAction(qc, "task_delegate", { p_task: task.id, p_user: uid, p_reason: null })
              .then(() => toast.success("Задача передана"))
              .catch((e) => toast.error(taskErrorText(e)));
          }}
        />
      </PopoverContent>
    </Popover>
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
      onSubmit={async () => {
        if (ask.required && !text.trim()) {
          setError("Напишите пару слов");
          return;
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
      <DialogHeader className="border-b px-4 py-4 sm:px-6">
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
