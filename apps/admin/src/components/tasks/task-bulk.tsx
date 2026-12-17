/**
 * Массовые действия над выбранными задачами (правки перед сдачей 2026-12-09):
 * передать исполнителю, срок, проект, срочность, завершить, отменить — одним
 * вызовом task_bulk. Права — как у каждой задачи отдельно: что не получилось,
 * показывается списком с причиной.
 */
import { useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowLeftRight,
  CalendarClock,
  CheckCircle2,
  FolderOpen,
  Loader2,
  X,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";

import { PeoplePicker } from "@/components/chats/dialogs";
import { useConfirm } from "@/components/confirm-dialog";
import { DeadlinePicker } from "@/components/tasks/deadline-picker";
import { ProjectTag } from "@/components/tasks/task-bits";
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
import { Textarea } from "@/components/ui/textarea";
import {
  invalidateTasks,
  taskErrorText,
  taskRpc,
  useMyProjects,
  useTaskClock,
  useWorkCalendar,
} from "@/lib/tasks/data";
import { playSound } from "@/lib/sounds";
import { plural } from "@/lib/tasks/logic";
import { BULK_LIMIT } from "@/lib/tasks/selection";
import type { TaskRow } from "@/lib/tasks/types";

type BulkResult = {
  ok: number;
  failed: { number: number | null; title: string | null; error: string }[];
};

const tasksWord = (n: number) => `${n} ${plural(n, "задача", "задачи", "задач")}`;

export function BulkBar({ tasks, onClear }: { tasks: TaskRow[]; onClear: () => void }) {
  const qc = useQueryClient();
  const projects = useMyProjects();
  const { confirm, confirmDialog } = useConfirm();
  const [busy, setBusy] = useState(false);
  const [assignOpen, setAssignOpen] = useState(false);
  const [projectOpen, setProjectOpen] = useState(false);
  const [deadlineOpen, setDeadlineOpen] = useState(false);
  const [failed, setFailed] = useState<BulkResult["failed"] | null>(null);
  const count = tasks.length;
  const over = count > BULK_LIMIT;

  const run = async (patch: Record<string, unknown>, reason: string | null = null) => {
    setBusy(true);
    try {
      const r = await taskRpc<BulkResult>("task_bulk", {
        p_tasks: tasks.map((t) => t.id),
        p: patch,
        p_reason: reason,
      });
      void invalidateTasks(qc);
      if (r.ok > 0 && patch.status === "complete") void playSound("success");
      if (r.failed.length === 0) {
        toast.success(`Изменено: ${tasksWord(r.ok)}`);
        onClear();
      } else {
        if (r.ok > 0) toast.success(`Изменено: ${tasksWord(r.ok)}`);
        setFailed(r.failed);
      }
    } catch (e) {
      toast.error(taskErrorText(e));
    } finally {
      setBusy(false);
    }
  };

  const ask = async (title: string, description: string, label: string, destructive: boolean) =>
    confirm({ title, description, confirmLabel: label, destructive });

  return (
    <div
      role="toolbar"
      aria-label="Действия с выбранными задачами"
      className="sticky top-2 z-20 flex flex-wrap items-center gap-2 rounded-lg border border-chat-accent/40 bg-background p-2 shadow-sm sm:px-3"
    >
      <span className="px-1 text-sm font-medium">
        {busy && <Loader2 className="mr-1.5 inline size-4 animate-spin" />}
        Выбрано: {tasksWord(count)}
      </span>
      {over ? (
        <span className="text-sm text-destructive">За раз — не больше {BULK_LIMIT}.</span>
      ) : (
        <>
          <Popover open={assignOpen} onOpenChange={setAssignOpen}>
            <PopoverTrigger asChild>
              <Button variant="outline" size="sm" disabled={busy}>
                <ArrowLeftRight className="size-4" /> Исполнитель
              </Button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-[min(24rem,calc(100vw-2rem))] space-y-2 p-3">
              <p className="text-sm text-muted-foreground">
                Новый исполнитель получит задачи, прежний останется наблюдателем.
              </p>
              <PeoplePicker
                single
                selected={[]}
                onToggle={(uid) => {
                  setAssignOpen(false);
                  void run({ assignee: uid });
                }}
              />
            </PopoverContent>
          </Popover>
          <Button variant="outline" size="sm" disabled={busy} onClick={() => setDeadlineOpen(true)}>
            <CalendarClock className="size-4" /> Срок
          </Button>
          <Popover open={projectOpen} onOpenChange={setProjectOpen}>
            <PopoverTrigger asChild>
              <Button variant="outline" size="sm" disabled={busy}>
                <FolderOpen className="size-4" /> Проект
              </Button>
            </PopoverTrigger>
            <PopoverContent mobileSheet align="start" className="max-h-80 w-64 overflow-y-auto p-1">
              <BulkOption
                onClick={() => {
                  setProjectOpen(false);
                  void run({ project_id: null });
                }}
              >
                Без проекта
              </BulkOption>
              {projects.map((p) => (
                <BulkOption
                  key={p.id}
                  onClick={() => {
                    setProjectOpen(false);
                    void run({ project_id: p.id });
                  }}
                >
                  <ProjectTag project={p} />
                </BulkOption>
              ))}
            </PopoverContent>
          </Popover>
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => void run({ urgent: !tasks.every((t) => t.urgent) })}
          >
            <AlertTriangle className="size-4" />
            {tasks.every((t) => t.urgent) ? "Снять «Срочно»" : "Срочно"}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={async () => {
              if (
                await ask(
                  `Завершить ${tasksWord(count)}?`,
                  "Задачи с «Требует проверки», где вы исполнитель, уйдут на проверку. Задачи с «Нужен результат» без результата останутся в работе.",
                  "Завершить",
                  false,
                )
              )
                void run({ status: "complete" });
            }}
          >
            <CheckCircle2 className="size-4" /> Завершить
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            className="text-destructive hover:text-destructive"
            onClick={async () => {
              if (
                await ask(
                  `Отменить ${tasksWord(count)}?`,
                  "Они уйдут в завершённые со статусом «Отменена». Вернуть можно кнопкой «Возобновить» в карточке.",
                  "Отменить задачи",
                  true,
                )
              )
                void run({ status: "cancel" });
            }}
          >
            <XCircle className="size-4" /> Отменить
          </Button>
        </>
      )}
      <Button variant="ghost" size="sm" className="ml-auto" onClick={onClear}>
        <X className="size-4" /> Снять выбор
      </Button>

      <BulkDeadlineDialog
        open={deadlineOpen}
        count={count}
        onClose={() => setDeadlineOpen(false)}
        onApply={(iso, reason) => {
          setDeadlineOpen(false);
          void run({ deadline: iso }, reason || null);
        }}
      />
      <Dialog open={!!failed} onOpenChange={(o) => !o && setFailed(null)}>
        <DialogContent className="flex flex-col gap-0 p-0 sm:max-w-lg">
          <DialogHeader className="border-b px-4 py-4 sm:px-6">
            <DialogTitle>Не изменено: {tasksWord(failed?.length ?? 0)}</DialogTitle>
            <DialogDescription>
              Остальные изменены. Эти остались как были — причина под каждой.
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            <ul className="space-y-2 text-sm">
              {failed?.map((f, i) => (
                <li key={f.number ?? `x${i}`}>
                  <span className="font-medium">
                    {f.number ? `#${f.number} ${f.title}` : "Задача недоступна"}
                  </span>
                  <span className="block text-muted-foreground">
                    {taskErrorText(new Error(f.error))}
                  </span>
                </li>
              ))}
            </ul>
          </DialogBody>
          <DialogFooter>
            <Button onClick={() => setFailed(null)}>Понятно</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {confirmDialog}
    </div>
  );
}

function BulkOption({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <button
      type="button"
      className="block w-full rounded px-2.5 py-1.5 text-left text-sm hover:bg-muted"
      onClick={onClick}
    >
      {children}
    </button>
  );
}

function BulkDeadlineDialog({
  open,
  count,
  onClose,
  onApply,
}: {
  open: boolean;
  count: number;
  onClose: () => void;
  onApply: (iso: string | null, reason: string) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex flex-col gap-0 p-0 sm:max-w-md">
        {open && <BulkDeadlineForm count={count} onClose={onClose} onApply={onApply} />}
      </DialogContent>
    </Dialog>
  );
}

function BulkDeadlineForm({
  count,
  onClose,
  onApply,
}: {
  count: number;
  onClose: () => void;
  onApply: (iso: string | null, reason: string) => void;
}) {
  const { tz, workdayEnd } = useTaskClock();
  const calendar = useWorkCalendar(tz);
  const [deadline, setDeadline] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <DialogForm
      onSubmit={() => {
        if (!deadline) {
          setError("Выберите срок");
          return;
        }
        onApply(deadline, reason.trim());
      }}
    >
      <DialogHeader className="border-b px-4 py-4 sm:px-6">
        <DialogTitle>Срок для {tasksWord(count)}</DialogTitle>
        <DialogDescription>Один срок всем выбранным задачам.</DialogDescription>
      </DialogHeader>
      <DialogBody className="space-y-4">
        <FormField label="Новый срок" required error={error} htmlFor="bulk-deadline">
          <DeadlinePicker
            id="bulk-deadline"
            value={deadline}
            onChange={(iso) => {
              setDeadline(iso);
              setError(null);
            }}
            tz={tz}
            workdayEnd={workdayEnd}
            calendar={calendar}
            allowClear={false}
          />
        </FormField>
        <FormField
          label="Причина переноса"
          optional
          hint="Нужна там, где вы исполнитель: постановщик увидит её в истории."
        >
          <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
        </FormField>
      </DialogBody>
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          Отмена
        </Button>
        <Button type="submit">Перенести</Button>
      </DialogFooter>
    </DialogForm>
  );
}
