/**
 * «Регулярные» (TASKS_CHATS_PLAN.md, 4.9): мои регулярные задачи — поля
 * задачи (название, исполнители, чек-листы, срок «через N рабочих дней»,
 * проект; шаблонов с 2026-12-17 нет) и расписание (каждый день, по рабочим дням, по дням недели, по числу
 * месяца, через N дней после закрытия), время в моём поясе. Задачи не
 * копятся: пока прежняя открыта, следующая ждёт её закрытия или прежняя
 * закрывается как пропущенная. Создаёт сервер (task_tick).
 */
import { useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Loader2, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { AdminShell } from "@/components/admin-shell";
import { useConfirm } from "@/components/confirm-dialog";
import { DescriptionField } from "@/components/description-field";
import { ChecklistsEditor } from "@/components/tasks/checklists-editor";
import { PeopleField, ProjectTag, TaskStatusChip } from "@/components/tasks/task-bits";
import { TaskTagsField } from "@/components/tasks/task-tags";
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
import { FormField, SwitchRow } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { descriptionDraft, pmToBlocks } from "@/lib/rich-text/blocknote";
import {
  recurrencesQuery,
  taskAction,
  taskErrorText,
  useMyProjects,
  useTaskClock,
} from "@/lib/tasks/data";
import {
  cleanLists,
  formatMoment,
  hhmm,
  recurrenceText,
  REMINDER_OPTIONS,
  ruleMonthdays,
  type DraftList,
} from "@/lib/tasks/logic";
import { cn } from "@/lib/utils";
import type { Recurrence, RecurrenceRule, RecurrenceTask } from "@/lib/tasks/types";
import { TaskLink } from "@/components/tasks/task-link";

/** Повтор — сегментами, как в «Календаре» (решение владельца 2026-12-18). */
const FREQS: { value: RecurrenceRule["freq"]; label: string; title: string }[] = [
  { value: "daily", label: "День", title: "Каждый день" },
  { value: "workdays", label: "Будни", title: "По рабочим дням" },
  { value: "weekly", label: "Неделя", title: "По дням недели" },
  { value: "monthly", label: "Месяц", title: "По числам месяца" },
  { value: "after_close", label: "После закрытия", title: "Через N дней после закрытия прежней" },
];
/** Что значит выбранный повтор — строкой под сегментами. */
const FREQ_HINTS: Record<RecurrenceRule["freq"], string> = {
  daily: "Каждый день, включая выходные.",
  workdays: "С понедельника по пятницу, кроме праздников производственного календаря.",
  weekly: "В отмеченные дни недели.",
  monthly: "В отмеченные числа. Если в месяце нет такого числа — в последний день месяца.",
  after_close:
    "Следующая задача появится, когда закроют прежнюю, — через указанное число дней, во время ниже.",
};
const WEEKDAYS = ["пн", "вт", "ср", "чт", "пт", "сб", "вс"];

/** Кнопка-кружок дня недели или числа месяца — как в форме события календаря. */
function DayToggle({
  on,
  onClick,
  children,
}: {
  on: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      className={cn(
        "h-9 min-w-9 rounded-full border text-sm font-medium tabular-nums transition-colors",
        on ? "border-primary bg-primary text-primary-foreground" : "bg-background hover:bg-muted",
      )}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

const NONE = "none";

const TIPS = {
  result: "Исполнитель не завершит задачу, пока не напишет результат: что сделано, ссылка, цифры.",
  reminder: "Напоминание вам — от срока каждой поставленной задачи. Без срока не работает.",
  mode: "Задачи не копятся. «Ждать» — следующая появится, когда закроют прежнюю. «Закрыть прежнюю» — прежняя закроется как пропущенная, новая появится по расписанию.",
};

export function RecurringPage() {
  const qc = useQueryClient();
  const { tz } = useTaskClock();
  const { data = [], isPending } = useQuery(recurrencesQuery);
  const { confirm, confirmDialog } = useConfirm();
  const [editing, setEditing] = useState<Partial<Recurrence> | null>(null);
  const save = (r: Recurrence, patch: Partial<Recurrence>) =>
    taskAction(qc, "task_recurrence_save", {
      p_id: r.id,
      p: {
        rule: r.rule,
        at_time: hhmm(r.at_time),
        mode: r.mode,
        active: r.active,
        ...patch,
      },
    }).catch((e) => toast.error(taskErrorText(e)));

  return (
    <AdminShell
      title="Регулярные задачи"
      actions={
        <Button onClick={() => setEditing({})}>
          <Plus className="size-4" /> Новая регулярная
        </Button>
      }
    >
      {isPending ? (
        <Skeleton className="h-40 w-full" />
      ) : data.length === 0 ? (
        <p className="rounded-lg border border-dashed bg-background px-4 py-10 text-center text-sm text-muted-foreground">
          Регулярная задача ставится сама по расписанию: «каждый понедельник в 10:00 — отчёт за
          неделю».
        </p>
      ) : (
        <div className="divide-y rounded-lg border bg-background">
          {data.map((r) => (
            <div key={r.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
              <Switch
                checked={r.active}
                aria-label={r.active ? "Выключить" : "Включить"}
                onCheckedChange={(v) => void save(r, { active: v })}
              />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2 font-medium">
                  {r.title}
                  {r.project && <ProjectTag project={r.project} />}
                </div>
                <div className="text-sm text-muted-foreground">
                  {recurrenceText(r.rule, r.at_time)}
                  {r.mode === "skip" ? " · незакрытая прежняя закрывается" : ""}
                </div>
                <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                  {r.active && r.next_run_at && (
                    <span>Следующая: {formatMoment(r.next_run_at, tz)}</span>
                  )}
                  {r.active && !r.next_run_at && <span>Следующая — после закрытия прежней</span>}
                  {r.last_task && (
                    <span className="inline-flex items-center gap-1.5">
                      Последняя:
                      <TaskLink number={r.last_task.number} className="underline">
                        открыть
                      </TaskLink>
                      <TaskStatusChip status={r.last_task.status} />
                    </span>
                  )}
                </div>
                {r.last_error && (
                  <div className="mt-1 flex items-center gap-1.5 text-xs text-destructive">
                    <AlertTriangle className="size-3.5" />
                    Выключена: {taskErrorText(new Error(r.last_error))}
                  </div>
                )}
              </div>
              <Button
                variant="ghost"
                size="icon"
                aria-label="Изменить"
                onClick={() => setEditing(r)}
              >
                <Pencil className="size-4" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                aria-label="Удалить"
                onClick={async () => {
                  const ok = await confirm({
                    title: "Удалить регулярную задачу?",
                    description: "Новые задачи по ней больше не появятся. Поставленные останутся.",
                    confirmLabel: "Удалить",
                  });
                  if (ok)
                    void taskAction(qc, "task_recurrence_delete", { p_id: r.id }).catch((e) =>
                      toast.error(taskErrorText(e)),
                    );
                }}
              >
                <Trash2 className="size-4" />
              </Button>
            </div>
          ))}
        </div>
      )}
      <RecurrenceDialog open={!!editing} initial={editing} onClose={() => setEditing(null)} />
      {confirmDialog}
    </AdminShell>
  );
}

function RecurrenceDialog({
  open,
  initial,
  onClose,
}: {
  open: boolean;
  initial: Partial<Recurrence> | null;
  onClose: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex max-h-[92dvh] flex-col gap-0 p-0 sm:max-w-2xl">
        {open && initial && (
          <RecurrenceForm key={initial.id ?? "new"} initial={initial} onClose={onClose} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function RecurrenceForm({
  initial,
  onClose,
}: {
  initial: Partial<Recurrence>;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const projects = useMyProjects();
  const t: RecurrenceTask = initial.task ?? { title: "" };
  const [title, setTitle] = useState(t.title ?? "");
  const [project, setProject] = useState(t.project_id || NONE);
  const [assignees, setAssignees] = useState<string[]>(t.assignees ?? []);
  const [taskMode, setTaskMode] = useState<"shared" | "separate">(t.mode ?? "shared");
  const [coassignees, setCoassignees] = useState<string[]>(t.coassignees ?? []);
  const [watchers, setWatchers] = useState<string[]>(t.watchers ?? []);
  // Описание с оформлением (картинки, списки) уходит как есть, пока текст не трогали.
  const doc = Array.isArray(t.description) && t.description.length ? t.description : null;
  const [descDoc, setDescDoc] = useState<unknown[] | null>(doc);
  const [descEditor, setDescEditor] = useState(() => descriptionDraft(doc));
  const [lists, setLists] = useState<DraftList[]>(t.checklists ?? []);
  const [days, setDays] = useState(
    t.deadline_days === null || t.deadline_days === undefined ? "" : String(t.deadline_days),
  );
  const [deadlineTime, setDeadlineTime] = useState(t.deadline_time ?? "");
  const [urgent, setUrgent] = useState(!!t.urgent);
  const [review, setReview] = useState(!!t.requires_review);
  const [resultRequired, setResultRequired] = useState(!!t.result_required);
  const [tags, setTags] = useState<string[]>(t.tags ?? []);
  const [reminder, setReminder] = useState(
    t.reminder?.before_minutes != null ? String(t.reminder.before_minutes) : "none",
  );
  const [titleError, setTitleError] = useState<string | null>(null);
  const rule = initial.rule;
  const [freq, setFreq] = useState<RecurrenceRule["freq"]>(rule?.freq ?? "weekly");
  const [weekdays, setWeekdays] = useState<number[]>(rule?.freq === "weekly" ? rule.weekdays : [1]);
  const [monthdays, setMonthdays] = useState<number[]>(
    rule?.freq === "monthly" ? ruleMonthdays(rule) : [new Date().getDate()],
  );
  const [afterDays, setAfterDays] = useState(
    String(rule?.freq === "after_close" ? rule.after_days : 1),
  );
  const [time, setTime] = useState(hhmm(initial.at_time ?? "09:00"));
  const [mode, setMode] = useState<"wait" | "skip">(initial.mode ?? "wait");
  const [saving, setSaving] = useState(false);

  const build = (): RecurrenceRule | null => {
    if (freq === "weekly") return weekdays.length ? { freq, weekdays } : null;
    if (freq === "monthly") return monthdays.length ? { freq, monthdays } : null;
    if (freq === "after_close") {
      const d = Number(afterDays);
      return d >= 0 && d <= 365 ? { freq, after_days: d } : null;
    }
    return { freq };
  };

  return (
    <DialogForm
      onSubmit={async () => {
        const r = build();
        if (!title.trim()) return void setTitleError("Что сделать");
        if (!r)
          return void toast.info(
            freq === "weekly"
              ? "Отметьте хотя бы один день недели"
              : freq === "monthly"
                ? "Отметьте хотя бы одно число месяца"
                : "Проверьте расписание",
          );
        if (reminder !== "none" && days.trim() === "")
          return void toast.info("Напоминание — от срока: сначала задайте срок задачи");
        setSaving(true);
        try {
          const n = days.trim() === "" ? null : Math.max(0, Math.min(365, Number(days)));
          await taskAction(qc, "task_recurrence_save", {
            p_id: initial.id ?? null,
            p: {
              task: {
                title: title.trim(),
                project_id: project === NONE ? null : project,
                description: descDoc ?? pmToBlocks(descEditor),
                assignees,
                mode: taskMode,
                coassignees,
                watchers,
                checklists: cleanLists(lists),
                urgent,
                requires_review: review,
                result_required: resultRequired,
                tags,
                reminder: reminder === "none" ? null : { before_minutes: Number(reminder) },
                deadline_days: n,
                deadline_time: deadlineTime || null,
              },
              rule: r,
              at_time: time,
              mode,
              active: initial.active ?? true,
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
        <DialogTitle>{initial.id ? "Регулярная задача" : "Новая регулярная задача"}</DialogTitle>
        <DialogDescription>
          Задачу ставите вы: сама, по расписанию, в вашем часовом поясе.
        </DialogDescription>
      </DialogHeader>
      <DialogBody className="space-y-4">
        <FormField label="Что сделать" required error={titleError}>
          <Input
            autoFocus
            value={title}
            maxLength={300}
            placeholder="Например: отчёт за неделю"
            onChange={(e) => {
              setTitle(e.target.value);
              setTitleError(null);
            }}
          />
        </FormField>
        {projects.length > 0 && (
          <FormField label="Проект">
            <Select value={project} onValueChange={setProject}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>Без проекта</SelectItem>
                {projects.map((pr) => (
                  <SelectItem key={pr.id} value={pr.id}>
                    {pr.title}
                  </SelectItem>
                ))}
                {project !== NONE && !projects.some((pr) => pr.id === project) && (
                  <SelectItem value={project}>Проект недоступен</SelectItem>
                )}
              </SelectContent>
            </Select>
          </FormField>
        )}
        <FormField
          label="Исполнитель"
          hint={assignees.length ? undefined : "Не выбран — вы"}
          htmlFor={null}
        >
          <PeopleField value={assignees} onChange={setAssignees} addLabel="Выбрать" />
        </FormField>
        {assignees.length > 1 && (
          <SegmentedControl
            aria-label="Как поставить нескольким"
            fullWidth
            value={taskMode}
            onChange={setTaskMode}
            options={[
              { value: "shared", label: "Одна общая задача" },
              { value: "separate", label: "Отдельная каждому" },
            ]}
          />
        )}
        <FormField label="Соисполнители" htmlFor={null}>
          <PeopleField value={coassignees} onChange={setCoassignees} exclude={assignees} />
        </FormField>
        <FormField label="Наблюдатели" htmlFor={null}>
          <PeopleField
            value={watchers}
            onChange={setWatchers}
            exclude={[...assignees, ...coassignees]}
          />
        </FormField>
        <FormField label="Описание" optional htmlFor="recurring-description">
          <DescriptionField
            id="recurring-description"
            initialDoc={descEditor}
            onDocChange={(d) => {
              setDescEditor(d);
              setDescDoc(null);
            }}
            placeholder="Подробности, ссылки, что считать готовым"
          />
        </FormField>
        <FormField label="Чек-листы" htmlFor={null}>
          <ChecklistsEditor lists={lists} onChange={setLists} />
        </FormField>
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField
            label="Срок: через сколько рабочих дней"
            hint="Считается со дня постановки. Пусто — без срока; 0 — в тот же день"
          >
            <Input
              type="number"
              min={0}
              max={365}
              value={days}
              onChange={(e) => setDays(e.target.value)}
            />
          </FormField>
          <FormField label="Ко времени" hint="Пусто — к концу рабочего дня">
            <Input
              type="time"
              value={deadlineTime}
              onChange={(e) => setDeadlineTime(e.target.value)}
            />
          </FormField>
        </div>
        <SwitchRow title="Срочно" checked={urgent} onCheckedChange={setUrgent} />
        <SwitchRow title="Требует проверки" checked={review} onCheckedChange={setReview} />
        <SwitchRow
          title="Нужен результат"
          tip={TIPS.result}
          checked={resultRequired}
          onCheckedChange={setResultRequired}
        />
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField label="Теги" htmlFor={null}>
            <TaskTagsField value={tags} onChange={setTags} />
          </FormField>
          <FormField label="Напомнить мне" hint={TIPS.reminder}>
            <Select value={reminder} onValueChange={setReminder}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {REMINDER_OPTIONS.map((o) => (
                  <SelectItem key={o.value} value={o.value}>
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </FormField>
        </div>
        <h3 className="border-t pt-4 text-sm font-semibold">Расписание</h3>
        <FormField label="Повторять" hint={FREQ_HINTS[freq]} htmlFor={null}>
          <SegmentedControl
            aria-label="Повторять"
            fullWidth
            value={freq}
            onChange={setFreq}
            options={FREQS}
          />
        </FormField>
        {freq === "weekly" && (
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Дни недели">
            {WEEKDAYS.map((w, i) => {
              const on = weekdays.includes(i + 1);
              return (
                <DayToggle
                  key={w}
                  on={on}
                  onClick={() =>
                    setWeekdays((d) =>
                      on ? d.filter((x) => x !== i + 1) : [...d, i + 1].sort((a, b) => a - b),
                    )
                  }
                >
                  {w}
                </DayToggle>
              );
            })}
          </div>
        )}
        {freq === "monthly" && (
          <div className="grid grid-cols-7 gap-1.5" role="group" aria-label="Числа месяца">
            {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => {
              const on = monthdays.includes(d);
              return (
                <DayToggle
                  key={d}
                  on={on}
                  onClick={() =>
                    setMonthdays((m) =>
                      on ? m.filter((x) => x !== d) : [...m, d].sort((a, b) => a - b),
                    )
                  }
                >
                  {d}
                </DayToggle>
              );
            })}
          </div>
        )}
        {freq === "after_close" && (
          <FormField
            label="Через сколько дней после закрытия"
            hint="0 — в тот же день, как только закроют прежнюю"
          >
            <Input
              type="number"
              min={0}
              max={365}
              value={afterDays}
              onChange={(e) => setAfterDays(e.target.value)}
            />
          </FormField>
        )}
        <FormField label="Во сколько ставить">
          <Input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
        </FormField>
        <FormField label="Если прежняя задача ещё открыта" tip={TIPS.mode} htmlFor={null}>
          <SegmentedControl
            aria-label="Если прежняя открыта"
            fullWidth
            value={mode}
            onChange={setMode}
            options={[
              { value: "wait", label: "Ждать её закрытия" },
              { value: "skip", label: "Закрыть прежнюю, поставить новую" },
            ]}
          />
        </FormField>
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
