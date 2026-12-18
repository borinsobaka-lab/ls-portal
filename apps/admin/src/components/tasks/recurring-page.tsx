/**
 * «Регулярные» (TASKS_CHATS_PLAN.md, 4.9): мои регулярные задачи — поля
 * задачи (название, исполнители, чек-листы, срок «через N рабочих дней»,
 * проект; шаблонов с 2026-12-17 нет) и расписание (каждый день, по рабочим дням, по дням недели, по числу
 * месяца, через N дней после закрытия), время в моём поясе. Задачи не
 * копятся: пока прежняя открыта, следующая ждёт её закрытия или прежняя
 * закрывается как пропущенная. Создаёт сервер (task_tick).
 * Окно устроено как «Новая задача» (решение владельца 2026-12-18): название,
 * свойства строками в две колонки, расписание, описание, чек-листы, настройки.
 */
import { useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  CalendarClock,
  Clock,
  Eye,
  FolderOpen,
  Hourglass,
  History,
  ListChecks,
  Loader2,
  Pencil,
  Plus,
  Repeat,
  Tag,
  Trash2,
  UserPen,
  UserRound,
  Users,
} from "lucide-react";
import { toast } from "sonner";

import { AdminShell } from "@/components/admin-shell";
import { useConfirm } from "@/components/confirm-dialog";
import { DescriptionField } from "@/components/description-field";
import { ChecklistsEditor } from "@/components/tasks/checklists-editor";
import {
  PeopleField,
  PersonLine,
  ProjectTag,
  PropRow,
  SeveralModeHint,
  TASK_SECTION,
  TaskBlockTitle,
  TaskStatusChip,
} from "@/components/tasks/task-bits";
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
import { useStaffProfile } from "@/hooks/use-staff-profile";
import { usePeople } from "@/lib/chats/people";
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
  plural,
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
  review: "Исполнитель не завершит задачу сам — отправит на проверку, вы примете или вернёте.",
  deadline:
    "Считается в рабочих днях со дня постановки. Пусто — без срока; 0 — в тот же день. Без времени — к концу рабочего дня.",
  result: "Исполнитель не завершит задачу, пока не напишет результат: что сделано, ссылка, цифры.",
  reminder: "Напоминание вам — от срока каждой поставленной задачи. Без срока не работает.",
  mode: "Задачи не копятся. «Ждать» — следующая появится, когда закроют прежнюю. «Закрыть прежнюю» — прежняя закроется как пропущенная, новая появится по расписанию.",
};

/** Кому ставится регулярная: «Исполнитель: Игорь · соисполнители: Ирина · срок в тот же день». */
function whoText(t: RecurrenceTask, name: (id: string) => string): string {
  const list = (ids: string[]) =>
    ids.length <= 3
      ? ids.map(name).join(", ")
      : `${ids.slice(0, 2).map(name).join(", ")} и ещё ${ids.length - 2}`;
  const a = t.assignees ?? [];
  const co = t.coassignees ?? [];
  const parts: string[] = [];
  if (a.length === 0) parts.push("Исполнитель — вы");
  else if (a.length === 1) parts.push(`Исполнитель: ${name(a[0])}`);
  else if (t.mode === "separate") parts.push(`Отдельная каждому (${a.length}): ${list(a)}`);
  else parts.push(`Общая задача: ${list(a)}`);
  if (co.length) parts.push(`соисполнители: ${list(co)}`);
  const d = t.deadline_days;
  parts.push(
    d == null
      ? "без срока"
      : d === 0
        ? "срок — в день постановки"
        : `срок — через ${d} ${plural(d, "рабочий день", "рабочих дня", "рабочих дней")}`,
  );
  return parts.join(" · ");
}

export function RecurringPage() {
  const qc = useQueryClient();
  const { tz } = useTaskClock();
  const { name } = usePeople();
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
                <div className="text-sm text-muted-foreground">{whoText(r.task, name)}</div>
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
      <DialogContent className="flex max-h-[92dvh] flex-col gap-0 p-0 sm:max-w-4xl">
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
  const { data: profile } = useStaffProfile();
  const me = profile?.id ?? "";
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

  const dn = Number(days);
  const deadlineText =
    days.trim() === ""
      ? "Срок: без срока."
      : `Срок: ${dn === 0 ? "в день постановки" : `через ${dn} ${plural(dn, "рабочий день", "рабочих дня", "рабочих дней")}`}, ${deadlineTime ? `к ${deadlineTime}` : "к концу рабочего дня"}.`;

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
                deadline_time: n === null ? null : deadlineTime || null,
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
      <DialogBody className="py-5">
        <div className="divide-y">
          <section className={cn(TASK_SECTION, "space-y-1.5")}>
            <Input
              autoFocus
              value={title}
              maxLength={300}
              aria-label="Название задачи"
              aria-invalid={!!titleError}
              placeholder="Что сделать? Например: отчёт за неделю"
              className="h-auto px-3 py-2 text-xl font-semibold md:text-xl"
              onChange={(e) => {
                setTitle(e.target.value);
                setTitleError(null);
              }}
            />
            {titleError && <p className="text-sm text-destructive">{titleError}</p>}
          </section>

          {/* Свойства — строками в две колонки, как в «Новой задаче». */}
          <section className={cn(TASK_SECTION, "space-y-2")}>
            <div className="grid gap-x-8 sm:grid-cols-2">
              <div className="min-w-0">
                <PropRow icon={UserPen} label="Постановщик">
                  <PersonLine id={me} />
                </PropRow>
                <PropRow icon={UserRound} label="Исполнитель">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <PeopleField value={assignees} onChange={setAssignees} addLabel="Выбрать" />
                    {assignees.length === 0 && (
                      <span className="text-xs text-muted-foreground">не выбран — вам</span>
                    )}
                  </div>
                </PropRow>
                <PropRow icon={Users} label="Соисполнители">
                  <PeopleField value={coassignees} onChange={setCoassignees} exclude={assignees} />
                </PropRow>
                <PropRow icon={Eye} label="Наблюдатели">
                  <PeopleField
                    value={watchers}
                    onChange={setWatchers}
                    exclude={[...assignees, ...coassignees]}
                  />
                </PropRow>
              </div>
              <div className="min-w-0">
                <PropRow icon={CalendarClock} label="Срок">
                  <div className="flex flex-wrap items-center gap-2 text-sm" title={TIPS.deadline}>
                    <span className="text-muted-foreground">через</span>
                    <Input
                      type="number"
                      min={0}
                      max={365}
                      value={days}
                      placeholder="—"
                      aria-label="Срок: через сколько рабочих дней"
                      className="h-8 w-16"
                      onChange={(e) => setDays(e.target.value)}
                    />
                    <span className="text-muted-foreground">раб. дн. к</span>
                    <Input
                      type="time"
                      value={deadlineTime}
                      aria-label="Срок: ко времени"
                      className="h-8 w-28"
                      disabled={days.trim() === ""}
                      onChange={(e) => setDeadlineTime(e.target.value)}
                    />
                  </div>
                </PropRow>
                {projects.length > 0 && (
                  <PropRow icon={FolderOpen} label="Проект">
                    <Select value={project} onValueChange={setProject}>
                      <SelectTrigger aria-label="Проект" className="h-8">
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
                  </PropRow>
                )}
                <PropRow icon={Tag} label="Теги">
                  <TaskTagsField value={tags} onChange={setTags} />
                </PropRow>
              </div>
            </div>
            <p className="text-xs text-muted-foreground">{deadlineText}</p>
            {assignees.length > 1 && (
              <SegmentedControl
                aria-label="Как поставить нескольким"
                fullWidth
                value={taskMode}
                onChange={setTaskMode}
                options={[
                  { value: "shared", label: "Одна общая задача" },
                  { value: "separate", label: `Отдельная каждому (${assignees.length})` },
                ]}
              />
            )}
            {assignees.length > 1 && <SeveralModeHint mode={taskMode} count={assignees.length} />}
          </section>

          <section className={cn(TASK_SECTION, "space-y-3")}>
            <h3 className="flex items-center gap-2 font-semibold">
              <Repeat className="size-4 text-muted-foreground" /> Расписание
            </h3>
            <SegmentedControl
              aria-label="Повторять"
              fullWidth
              value={freq}
              onChange={setFreq}
              options={FREQS}
            />
            <p className="text-xs text-muted-foreground">{FREQ_HINTS[freq]}</p>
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
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Числа месяца">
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
            <div className="grid gap-x-8 sm:grid-cols-2">
              <div className="min-w-0">
                {freq === "after_close" && (
                  <PropRow icon={Hourglass} label="Через дней">
                    <Input
                      type="number"
                      min={0}
                      max={365}
                      value={afterDays}
                      title="0 — в тот же день, как только закроют прежнюю"
                      aria-label="Через сколько дней после закрытия"
                      className="h-8 w-20"
                      onChange={(e) => setAfterDays(e.target.value)}
                    />
                  </PropRow>
                )}
                <PropRow icon={Clock} label="Во сколько">
                  <Input
                    type="time"
                    value={time}
                    aria-label="Во сколько ставить"
                    className="h-8 w-28"
                    onChange={(e) => setTime(e.target.value)}
                  />
                </PropRow>
              </div>
              <div className="min-w-0">
                <PropRow icon={History} label="Не закрыта">
                  <Select value={mode} onValueChange={(v) => setMode(v as "wait" | "skip")}>
                    <SelectTrigger
                      aria-label="Если прежняя задача ещё открыта"
                      title={TIPS.mode}
                      className="h-8"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="wait">Ждать её закрытия</SelectItem>
                      <SelectItem value="skip">Закрыть, поставить новую</SelectItem>
                    </SelectContent>
                  </Select>
                </PropRow>
              </div>
            </div>
          </section>

          <section className={cn(TASK_SECTION, "space-y-3")}>
            <h3 className="font-semibold">Описание</h3>
            <DescriptionField
              id="recurring-description"
              initialDoc={descEditor}
              onDocChange={(d) => {
                setDescEditor(d);
                setDescDoc(null);
              }}
              placeholder="Подробности, ссылки, что считать готовым"
            />
          </section>

          <section className={cn(TASK_SECTION, "space-y-3")}>
            <h3 className="flex items-center gap-2 font-semibold">
              <ListChecks className="size-4 text-muted-foreground" /> Чек-листы
            </h3>
            <ChecklistsEditor lists={lists} onChange={setLists} />
          </section>

          <section className={cn(TASK_SECTION, "space-y-4")}>
            <TaskBlockTitle>Настройки</TaskBlockTitle>
            <div className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
              <div className="min-w-0 space-y-3">
                <SwitchRow
                  title="Требует проверки"
                  tip={TIPS.review}
                  checked={review}
                  onCheckedChange={setReview}
                />
                <SwitchRow
                  title="Нужен результат"
                  tip={TIPS.result}
                  checked={resultRequired}
                  onCheckedChange={setResultRequired}
                />
                <SwitchRow title="Срочно" checked={urgent} onCheckedChange={setUrgent} />
              </div>
              <div className="min-w-0">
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
            </div>
          </section>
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
