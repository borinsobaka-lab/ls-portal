/**
 * Окно регулярной задачи — из «Регулярных» и из карточки задачи («Повтор»).
 * Устроено как «Новая задача» (решение владельца 2026-12-18): название,
 * свойства строками в две колонки, расписание, описание, чек-листы, настройки.
 */
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2, Repeat } from "lucide-react";
import { toast } from "sonner";

import { DraftDeadline } from "@/components/tasks/draft-deadline";
import {
  FREQS,
  ScheduleExample,
  ScheduleFields,
  useSchedule,
} from "@/components/tasks/schedule-fields";
import { TASK_SECTION } from "@/components/tasks/task-bits";
import { TaskDraftDetails, TaskDraftMain } from "@/components/tasks/task-draft-fields";
import { useTaskDraft } from "@/components/tasks/use-task-draft";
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
import { SegmentedControl } from "@/components/ui/segmented-control";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useStaffProfile } from "@/hooks/use-staff-profile";
import { remindRequired } from "@/lib/required-fields";
import { taskAction, taskErrorText } from "@/lib/tasks/data";
import type { Recurrence, RecurrenceRule, RecurrenceTask } from "@/lib/tasks/types";
import { cn } from "@/lib/utils";

export function RecurrenceDialog({
  open,
  initial,
  onClose,
  firstTasks,
}: {
  open: boolean;
  initial: Partial<Recurrence> | null;
  onClose: () => void;
  /** Повтор для уже поставленной задачи: она — первая в расписании. */
  firstTasks?: string[];
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex max-h-[92dvh] flex-col gap-0 p-0 sm:max-w-4xl">
        {open && initial && (
          <RecurrenceForm
            key={initial.id ?? "new"}
            initial={initial}
            onClose={onClose}
            firstTasks={firstTasks}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function RecurrenceForm({
  initial,
  onClose,
  firstTasks,
}: {
  initial: Partial<Recurrence>;
  onClose: () => void;
  firstTasks?: string[];
}) {
  const qc = useQueryClient();
  const { data: profile } = useStaffProfile();
  const me = profile?.id ?? "";
  const t: RecurrenceTask = initial.task ?? { title: "" };
  const draft = useTaskDraft(t);
  const schedule = useSchedule(initial);
  const [saving, setSaving] = useState(false);

  return (
    <DialogForm
      onSubmit={async (form) => {
        const empty = draft.missing();
        if (empty.length) return remindRequired(form, empty);
        const task = draft.build();
        if (!task) return;
        const r = schedule.build();
        if (!r) return;
        setSaving(true);
        try {
          await taskAction(qc, "task_recurrence_save", {
            p_id: initial.id ?? null,
            p: {
              task,
              rule: r,
              at_time: schedule.time,
              mode: schedule.mode,
              active: initial.active ?? true,
              ...(firstTasks ? { first_tasks: firstTasks } : {}),
            },
          });
          toast.success("Расписание сохранено");
          onClose();
        } catch (e) {
          toast.error(taskErrorText(e));
        } finally {
          setSaving(false);
        }
      }}
    >
      <DialogHeader className="border-b px-4 py-4 sm:px-6">
        <DialogTitle>
          {initial.id
            ? "Регулярная задача"
            : firstTasks
              ? "Повтор задачи"
              : "Новая регулярная задача"}
        </DialogTitle>
        <DialogDescription>
          {firstTasks
            ? "Эта задача уже поставлена — следующие появятся сами, с этими полями и по расписанию."
            : "Портал сам будет ставить такую задачу от вашего имени — в дни и время, которые вы выберете."}
        </DialogDescription>
      </DialogHeader>
      <DialogBody className="py-5">
        <div className="divide-y">
          <TaskDraftMain draft={draft} me={me} deadline={false} />

          <section className={cn(TASK_SECTION, "space-y-4")}>
            <h3 className="flex items-center gap-2 font-semibold">
              <Repeat className="size-4 text-muted-foreground" /> Когда ставить и когда выполнить
            </h3>
            {/* На телефоне пять сегментов не помещаются — там список. */}
            <Select
              value={schedule.freq}
              onValueChange={(v) => schedule.setFreq(v as RecurrenceRule["freq"])}
            >
              <SelectTrigger aria-label="Повторять" className="sm:hidden">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {FREQS.map((f) => (
                  <SelectItem key={f.value} value={f.value}>
                    {f.title}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <SegmentedControl
              aria-label="Повторять"
              className="max-sm:hidden"
              fullWidth
              value={schedule.freq}
              onChange={schedule.setFreq}
              options={FREQS}
            />
            <ScheduleFields schedule={schedule}>
              <FormField
                label="Срок выполнения"
                tip="Одну дату выбрать нельзя: задача повторяется, и у каждой новой срок свой. Он считается от дня, когда она появилась, без выходных и праздников."
                htmlFor={null}
              >
                <DraftDeadline draft={draft} />
              </FormField>
            </ScheduleFields>
            <ScheduleExample
              schedule={schedule}
              deadlineDays={draft.days.trim() === "" ? null : Number(draft.days)}
              deadlineTime={draft.deadlineTime || null}
              firstPosted={!!firstTasks}
              isNew={!initial.id}
            />
          </section>

          <TaskDraftDetails draft={draft} id="recurring-description" />
        </div>
      </DialogBody>
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          Отмена
        </Button>
        <Button type="submit" disabled={saving}>
          {saving && <Loader2 className="size-4 animate-spin" />}
          Сохранить
        </Button>
      </DialogFooter>
    </DialogForm>
  );
}
