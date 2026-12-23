/**
 * Расписание повтора: как часто, в какие дни, во сколько, что делать, если
 * прошлую не выполнили, и пример на настоящих датах (ScheduleExample). Одно на окно регулярной задачи (recurrence-dialog.tsx) и
 * «Повтор» в «Новой задаче» (task-form.tsx).
 */
import { useState, type ReactNode } from "react";
import { toast } from "sonner";

import { FormField, InfoNote } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { useTaskClock, useWorkCalendar } from "@/lib/tasks/data";
import { hhmm, plural, ruleMonthdays } from "@/lib/tasks/logic";
import { longMoment, recurrenceExample } from "@/lib/tasks/recurrence";
import { offsetText } from "@/lib/tasks/templates";
import type { Recurrence, RecurrenceRule } from "@/lib/tasks/types";
import { cn } from "@/lib/utils";

/** Повтор — сегментами, как в «Календаре» (решение владельца 2026-12-18). */
export const FREQS: { value: RecurrenceRule["freq"]; label: string; title: string }[] = [
  { value: "daily", label: "День", title: "Каждый день" },
  { value: "workdays", label: "Будни", title: "По рабочим дням" },
  { value: "weekly", label: "Неделя", title: "По дням недели" },
  { value: "monthly", label: "Месяц", title: "По числам месяца" },
  { value: "after_close", label: "После выполнения", title: "После выполнения прошлой" },
];

/** Что значит выбранный повтор — строкой под сегментами. */
const FREQ_HINTS: Record<RecurrenceRule["freq"], string> = {
  daily: "Каждый день, включая выходные.",
  workdays: "С понедельника по пятницу, кроме праздников производственного календаря.",
  weekly: "В отмеченные дни недели.",
  monthly: "В отмеченные числа. Если в месяце нет такого числа — в последний день месяца.",
  after_close: "Дат в расписании нет: новая задача появляется, когда выполнят прошлую.",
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

/** Прошлая не выполнена, а пора ставить новую: открытой всегда остаётся одна. */
const MODES = [
  {
    value: "wait",
    title: "Не ставить новую",
    hint: "Новая появится, как только выполнят прошлую.",
  },
  {
    value: "skip",
    title: "Заменить новой",
    hint: "Прошлая отменится как пропущенная, новая появится по расписанию.",
  },
] as const;

export type Schedule = ReturnType<typeof useSchedule>;

export function useSchedule(initial: Partial<Pick<Recurrence, "rule" | "at_time" | "mode">> = {}) {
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

  /** Правило; чего-то не хватает — null. */
  const readRule = (): RecurrenceRule | null => {
    if (freq === "weekly") return weekdays.length ? { freq, weekdays } : null;
    if (freq === "monthly") return monthdays.length ? { freq, monthdays } : null;
    if (freq === "after_close") {
      const d = Number(afterDays);
      return afterDays.trim() !== "" && Number.isInteger(d) && d >= 0 && d <= 365
        ? { freq, after_days: d }
        : null;
    }
    return { freq };
  };
  /** То же для записи: чего-то не хватает — подсказка на экране. */
  const build = (): RecurrenceRule | null => {
    const r = readRule();
    if (r && !time) {
      toast.info("Укажите, во сколько появится задача");
      return null;
    }
    if (!r)
      toast.info(
        freq === "weekly"
          ? "Отметьте хотя бы один день недели"
          : freq === "monthly"
            ? "Отметьте хотя бы одно число месяца"
            : "Проверьте расписание",
      );
    return r;
  };

  return {
    build,
    rule: readRule,
    freq,
    setFreq,
    weekdays,
    setWeekdays,
    monthdays,
    setMonthdays,
    afterDays,
    setAfterDays,
    time,
    setTime,
    mode,
    setMode,
  };
}

/** Поля под выбранной частотой (саму частоту выбирают снаружи). */
export function ScheduleFields({
  schedule: s,
  children,
}: {
  schedule: Schedule;
  /** Поле рядом со временем — срок выполнения регулярной. */
  children?: ReactNode;
}) {
  return (
    <div className="space-y-4">
      <p className="text-xs text-muted-foreground">{FREQ_HINTS[s.freq]}</p>
      {s.freq === "weekly" && (
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Дни недели">
          {WEEKDAYS.map((w, i) => {
            const on = s.weekdays.includes(i + 1);
            return (
              <DayToggle
                key={w}
                on={on}
                onClick={() =>
                  s.setWeekdays((d) =>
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
      {s.freq === "monthly" && (
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Числа месяца">
          {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => {
            const on = s.monthdays.includes(d);
            return (
              <DayToggle
                key={d}
                on={on}
                onClick={() =>
                  s.setMonthdays((m) =>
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
      <div className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
        {s.freq === "after_close" && (
          <FormField
            label="Через сколько дней после выполнения"
            hint="0 — в тот же день"
            className="sm:col-span-2"
          >
            <Input
              type="number"
              min={0}
              max={365}
              value={s.afterDays}
              className="w-24"
              onChange={(e) => s.setAfterDays(e.target.value)}
            />
          </FormField>
        )}
        <FormField
          label="Во сколько появится задача"
          hint="В это время исполнитель получит задачу и уведомление"
        >
          <Input
            type="time"
            value={s.time}
            className="w-32"
            onChange={(e) => s.setTime(e.target.value)}
          />
        </FormField>
        {children}
      </div>
      {s.freq !== "after_close" && (
        <FormField label="Если прошлую задачу ещё не выполнили" htmlFor={null}>
          <RadioGroup
            value={s.mode}
            onValueChange={(v) => s.setMode(v as "wait" | "skip")}
            aria-label="Если прошлую задачу ещё не выполнили"
            className="sm:grid-cols-2"
          >
            {MODES.map((m) => (
              <label
                key={m.value}
                className="flex cursor-pointer items-start gap-3 rounded-md border bg-background p-3"
              >
                <RadioGroupItem value={m.value} className="mt-0.5 shrink-0" />
                <span className="space-y-0.5">
                  <span className="block text-sm font-medium">{m.title}</span>
                  <span className="block text-xs text-muted-foreground">{m.hint}</span>
                </span>
              </label>
            ))}
          </RadioGroup>
        </FormField>
      )}
    </div>
  );
}

/** Итог на настоящих датах: когда появится задача и до какого числа её выполнить. */
export function ScheduleExample({
  schedule: s,
  deadlineDays,
  deadlineTime,
  firstPosted = false,
  isNew = false,
}: {
  schedule: Schedule;
  /** null — без срока. */
  deadlineDays: number | null;
  deadlineTime: string | null;
  /** Первая задача уже поставлена (или ставится сейчас) — речь о следующей. */
  firstPosted?: boolean;
  /** Новая регулярная: «после выполнения» ставит первую сразу. */
  isNew?: boolean;
}) {
  const { tz, workdayEnd } = useTaskClock();
  const cal = useWorkCalendar(tz);
  const rule = s.rule();
  if (!rule || !s.time) return null;
  if (rule.freq === "after_close") {
    const after =
      rule.after_days === 0
        ? "в тот же день, когда выполнят прошлую,"
        : `через ${rule.after_days} ${plural(rule.after_days, "день", "дня", "дней")} после выполнения прошлой`;
    return (
      <InfoNote variant="info">
        {isNew && !firstPosted && <p>Первая задача появится сразу после сохранения.</p>}
        <p>
          Следующая задача появится {after} в {hhmm(s.time)}.
        </p>
        {deadlineDays !== null && (
          <p>
            Срок — {offsetText(deadlineDays)}, до {hhmm(deadlineTime || workdayEnd)}.
          </p>
        )}
      </InfoNote>
    );
  }
  const ex = recurrenceExample(
    rule,
    s.time,
    { deadline_days: deadlineDays, deadline_time: deadlineTime },
    { now: new Date(), tz, workdayEnd, cal },
    firstPosted,
  );
  if (!ex) return null;
  return (
    <InfoNote variant={ex.late ? "warning" : "info"}>
      <p>
        {firstPosted ? "Следующая" : "Ближайшая"} задача появится:{" "}
        <b className="font-semibold">{longMoment(ex.posted, tz)}</b>
      </p>
      <p>
        {ex.deadline ? (
          <>
            Выполнить её нужно до: <b className="font-semibold">{longMoment(ex.deadline, tz)}</b>
          </>
        ) : (
          "Срока у неё не будет."
        )}
      </p>
      {ex.late && (
        <p className="font-medium">
          Срок наступит раньше, чем появится задача, — она сразу будет просроченной. Сделайте срок
          позже.
        </p>
      )}
    </InfoNote>
  );
}
