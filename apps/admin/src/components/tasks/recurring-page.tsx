/**
 * «Регулярные» (TASKS_CHATS_PLAN.md, 4.9): мои регулярные задачи — поля
 * задачи (название, исполнители, чек-листы, срок «через N рабочих дней»,
 * проект — task-draft-fields.tsx) и расписание (каждый день, по рабочим дням, по дням недели, по числу
 * месяца, через N дней после закрытия), время в моём поясе. Задачи не
 * копятся: пока прежняя открыта, следующая ждёт её закрытия или прежняя
 * закрывается как пропущенная. Создаёт сервер (task_tick).
 * В списке — и мои, и те, что поставили мне другие (исполнителем,
 * соисполнителем или наблюдателем): их только смотрят, фильтр — «Все / Мои /
 * Поставили мне» (решение владельца 2026-12-23).
 * Окно устроено как «Новая задача» (решение владельца 2026-12-18): название,
 * свойства строками в две колонки, расписание, описание, чек-листы, настройки.
 */
import { useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Clock,
  Hourglass,
  History,
  Loader2,
  Pencil,
  Plus,
  Repeat,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";

import { AdminShell } from "@/components/admin-shell";
import { useConfirm } from "@/components/confirm-dialog";
import { TableToolbar, ToolbarSearch } from "@/components/table-toolbar";
import { ProjectTag, PropRow, TASK_SECTION, TaskStatusChip } from "@/components/tasks/task-bits";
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
import { useRememberedState } from "@/hooks/use-remembered-state";
import { useStaffProfile } from "@/hooks/use-staff-profile";
import { usePeople } from "@/lib/chats/people";
import { recurrencesQuery, taskAction, taskErrorText, useTaskClock } from "@/lib/tasks/data";
import { formatMoment, hhmm, plural, recurrenceText, ruleMonthdays } from "@/lib/tasks/logic";
import { cn } from "@/lib/utils";
import { whoText } from "@/lib/tasks/templates";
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

const TIPS = {
  mode: "Задачи не копятся. «Ждать» — следующая появится, когда закроют прежнюю. «Закрыть прежнюю» — прежняя закроется как пропущенная, новая появится по расписанию.",
};

type Whose = "all" | "mine" | "others";

const ROLE_TEXT = {
  assignee: "вы исполнитель",
  coassignee: "вы соисполнитель",
  watcher: "вы наблюдатель",
};

export function RecurringPage() {
  const qc = useQueryClient();
  const { tz } = useTaskClock();
  const { name } = usePeople();
  const { data = [], isPending } = useQuery(recurrencesQuery);
  const [whose, setWhose] = useRememberedState<Whose>("task-recurring", "whose", "all");
  const [q, setQ] = useState("");
  const query = q.trim().toLowerCase();
  const mineCount = data.filter((r) => r.mine).length;
  const rows = data.filter(
    (r) =>
      (whose === "all" || r.mine === (whose === "mine")) &&
      (!query || r.title.toLowerCase().includes(query)),
  );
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
      <div className="space-y-4">
        <TableToolbar>
          <ToolbarSearch value={q} onChange={setQ} placeholder="Название задачи" />
          <SegmentedControl
            aria-label="Чьи регулярные задачи"
            value={whose}
            onChange={setWhose}
            options={[
              { value: "all", label: `Все (${data.length})` },
              { value: "mine", label: `Мои (${mineCount})` },
              { value: "others", label: `Поставили мне (${data.length - mineCount})` },
            ]}
          />
        </TableToolbar>
        {isPending ? (
          <Skeleton className="h-40 w-full" />
        ) : data.length === 0 ? (
          <p className="rounded-lg border border-dashed bg-background px-4 py-10 text-center text-sm text-muted-foreground">
            Регулярная задача ставится сама по расписанию: «каждый понедельник в 10:00 — отчёт за
            неделю».
          </p>
        ) : rows.length === 0 ? (
          <p className="rounded-lg border border-dashed bg-background px-4 py-10 text-center text-sm text-muted-foreground">
            {query
              ? "Ничего не нашлось"
              : whose === "others"
                ? "Другие сотрудники регулярных задач вам не поставили"
                : "Своих регулярных задач у вас пока нет"}
          </p>
        ) : (
          <div className="divide-y rounded-lg border bg-background">
            {rows.map((r) => (
              <div key={r.id} className="flex flex-wrap items-start gap-3 px-4 py-3">
                {r.mine && (
                  <Switch
                    checked={r.active}
                    aria-label={r.active ? "Выключить" : "Включить"}
                    onCheckedChange={(v) => void save(r, { active: v })}
                  />
                )}
                <div className="min-w-0 flex-1 basis-60">
                  <div className="flex flex-wrap items-center gap-2 font-medium">
                    {r.title}
                    {r.project && (
                      <ProjectTag
                        project={r.project}
                        className="text-sm font-normal text-muted-foreground"
                      />
                    )}
                  </div>
                  <div className="text-sm text-muted-foreground">
                    {recurrenceText(r.rule, r.at_time)}
                    {r.mode === "skip" ? " · незакрытая прежняя закрывается" : ""}
                  </div>
                  <div className="text-sm text-muted-foreground">
                    {whoText(
                      r.task,
                      name,
                      r.mine ? "Исполнитель — вы" : `Исполнитель: ${name(r.owner_id)}`,
                    )}
                  </div>
                  {!r.mine && (
                    <div className="text-sm text-muted-foreground">
                      Постановщик: {name(r.owner_id)}
                      {r.my_role ? ` · ${ROLE_TEXT[r.my_role]}` : ""}
                    </div>
                  )}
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
                {r.mine && (
                  <div className="ml-auto flex items-center gap-1">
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
                          description:
                            "Новые задачи по ней больше не появятся. Поставленные останутся.",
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
                )}
              </div>
            ))}
          </div>
        )}
        <RecurrenceDialog open={!!editing} initial={editing} onClose={() => setEditing(null)} />
      </div>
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
  const { data: profile } = useStaffProfile();
  const me = profile?.id ?? "";
  const t: RecurrenceTask = initial.task ?? { title: "" };
  const draft = useTaskDraft(t);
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
        const task = draft.build();
        if (!task) return;
        if (!r)
          return void toast.info(
            freq === "weekly"
              ? "Отметьте хотя бы один день недели"
              : freq === "monthly"
                ? "Отметьте хотя бы одно число месяца"
                : "Проверьте расписание",
          );
        setSaving(true);
        try {
          await taskAction(qc, "task_recurrence_save", {
            p_id: initial.id ?? null,
            p: {
              task,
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
          <TaskDraftMain draft={draft} me={me} />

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
