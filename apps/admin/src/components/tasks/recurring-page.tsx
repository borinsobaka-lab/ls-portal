/**
 * «Регулярные» (TASKS_CHATS_PLAN.md, 4.9): мои регулярные задачи — поля
 * задачи (название, исполнители, чек-листы, срок «через N рабочих дней»,
 * проект; шаблонов с 2026-12-17 нет) и расписание (каждый день, по рабочим дням, по дням недели, по числу
 * месяца, через N дней после закрытия), время в моём поясе. Задачи не
 * копятся: пока прежняя открыта, следующая ждёт её закрытия или прежняя
 * закрывается как пропущенная. Создаёт сервер (task_tick).
 */
import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Loader2, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { AdminShell } from "@/components/admin-shell";
import { useConfirm } from "@/components/confirm-dialog";
import { DescriptionField } from "@/components/description-field";
import { ChecklistsEditor } from "@/components/tasks/checklists-editor";
import { PeopleField, ProjectTag, TaskStatusChip } from "@/components/tasks/task-bits";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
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
import { cleanLists, formatMoment, hhmm, recurrenceText, type DraftList } from "@/lib/tasks/logic";
import type { Recurrence, RecurrenceRule, RecurrenceTask } from "@/lib/tasks/types";

const FREQS: { value: RecurrenceRule["freq"]; label: string }[] = [
  { value: "daily", label: "Каждый день" },
  { value: "workdays", label: "По рабочим дням" },
  { value: "weekly", label: "По дням недели" },
  { value: "monthly", label: "Каждый месяц" },
  { value: "after_close", label: "Через N дней после закрытия прежней" },
];
const WEEKDAYS = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];

const NONE = "none";

const TIPS = {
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
                      <Link
                        to="/tasks/$number"
                        params={{ number: String(r.last_task.number) }}
                        className="underline"
                      >
                        #{r.last_task.number}
                      </Link>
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
  const [titleError, setTitleError] = useState<string | null>(null);
  const rule = initial.rule;
  const [freq, setFreq] = useState<RecurrenceRule["freq"]>(rule?.freq ?? "weekly");
  const [weekdays, setWeekdays] = useState<number[]>(rule?.freq === "weekly" ? rule.weekdays : [1]);
  const [monthday, setMonthday] = useState(String(rule?.freq === "monthly" ? rule.monthday : 1));
  const [afterDays, setAfterDays] = useState(
    String(rule?.freq === "after_close" ? rule.after_days : 1),
  );
  const [time, setTime] = useState(hhmm(initial.at_time ?? "09:00"));
  const [mode, setMode] = useState<"wait" | "skip">(initial.mode ?? "wait");
  const [startNow, setStartNow] = useState(false);
  const [saving, setSaving] = useState(false);

  const build = (): RecurrenceRule | null => {
    if (freq === "weekly") return weekdays.length ? { freq, weekdays } : null;
    if (freq === "monthly") {
      const d = Number(monthday);
      return d >= 1 && d <= 31 ? { freq, monthday: d } : null;
    }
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
        if (!r) return void toast.info("Проверьте расписание");
        setSaving(true);
        try {
          const n = days.trim() === "" ? null : Math.max(0, Math.min(365, Number(days)));
          await taskAction(qc, "task_recurrence_save", {
            p_id: initial.id ?? null,
            p: {
              task: {
                title: title.trim(),
                project_id: project === NONE ? null : project,
                description: descDoc ?? pmToBlocks(descEditor.doc),
                assignees,
                mode: taskMode,
                coassignees,
                watchers,
                checklists: cleanLists(lists),
                urgent,
                requires_review: review,
                deadline_days: n,
                deadline_time: deadlineTime || null,
              },
              rule: r,
              at_time: time,
              mode,
              active: initial.active ?? true,
              start_now: startNow,
            },
          });
          toast.success(
            startNow ? "Первая задача появится в течение минуты" : "Расписание сохранено",
          );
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
        <FormField
          label="Описание"
          optional
          htmlFor="recurring-description"
          hint={
            descEditor.lossy && descDoc
              ? "В описании есть картинки или файлы: правка здесь их уберёт"
              : undefined
          }
        >
          <DescriptionField
            id="recurring-description"
            initialDoc={descEditor.doc}
            onDocChange={(d) => {
              setDescEditor({ doc: d, lossy: false });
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
        <h3 className="border-t pt-4 text-sm font-semibold">Расписание</h3>
        <FormField label="Повторять">
          <Select value={freq} onValueChange={(v) => setFreq(v as RecurrenceRule["freq"])}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {FREQS.map((f) => (
                <SelectItem key={f.value} value={f.value}>
                  {f.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FormField>
        {freq === "weekly" && (
          <div className="flex flex-wrap gap-3">
            {WEEKDAYS.map((w, i) => (
              <label key={w} className="flex items-center gap-1.5 text-sm">
                <Checkbox
                  checked={weekdays.includes(i + 1)}
                  onCheckedChange={(v) =>
                    setWeekdays((d) =>
                      v === true ? [...d, i + 1].sort() : d.filter((x) => x !== i + 1),
                    )
                  }
                />
                {w}
              </label>
            ))}
          </div>
        )}
        {freq === "monthly" && (
          <FormField label="Число месяца" hint="31 — в последний день месяца, если дней меньше">
            <Input
              type="number"
              min={1}
              max={31}
              value={monthday}
              onChange={(e) => setMonthday(e.target.value)}
            />
          </FormField>
        )}
        {freq === "after_close" && (
          <FormField label="Через сколько дней после закрытия">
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
        <SwitchRow title="Первую задачу — сразу" checked={startNow} onCheckedChange={setStartNow} />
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
