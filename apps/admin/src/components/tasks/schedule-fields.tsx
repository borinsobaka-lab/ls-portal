/**
 * Расписание повтора: как часто, в какие дни, во сколько, что делать с
 * незакрытой прежней. Одно на окно регулярной задачи (recurrence-dialog.tsx) и
 * «Повтор» в «Новой задаче» (task-form.tsx).
 */
import { useState, type ReactNode } from "react";
import { Clock, History, Hourglass } from "lucide-react";
import { toast } from "sonner";

import { PropRow } from "@/components/tasks/task-bits";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { hhmm, ruleMonthdays } from "@/lib/tasks/logic";
import type { Recurrence, RecurrenceRule } from "@/lib/tasks/types";
import { cn } from "@/lib/utils";

/** Повтор — сегментами, как в «Календаре» (решение владельца 2026-12-18). */
export const FREQS: { value: RecurrenceRule["freq"]; label: string; title: string }[] = [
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

  /** Правило; чего-то не хватает — подсказка на экране и null. */
  const rules = (): RecurrenceRule | null => {
    if (freq === "weekly") return weekdays.length ? { freq, weekdays } : null;
    if (freq === "monthly") return monthdays.length ? { freq, monthdays } : null;
    if (freq === "after_close") {
      const d = Number(afterDays);
      return d >= 0 && d <= 365 ? { freq, after_days: d } : null;
    }
    return { freq };
  };
  const build = (): RecurrenceRule | null => {
    const r = rules();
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
export function ScheduleFields({ schedule: s }: { schedule: Schedule }) {
  return (
    <div className="space-y-3">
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
      <div className="grid gap-x-8 sm:grid-cols-2">
        <div className="min-w-0">
          {s.freq === "after_close" && (
            <PropRow icon={Hourglass} label="Через дней">
              <Input
                type="number"
                min={0}
                max={365}
                value={s.afterDays}
                title="0 — в тот же день, как только закроют прежнюю"
                aria-label="Через сколько дней после закрытия"
                className="h-8 w-20"
                onChange={(e) => s.setAfterDays(e.target.value)}
              />
            </PropRow>
          )}
          <PropRow icon={Clock} label="Во сколько">
            <Input
              type="time"
              value={s.time}
              aria-label="Во сколько ставить"
              className="h-8 w-36"
              onChange={(e) => s.setTime(e.target.value)}
            />
          </PropRow>
        </div>
        <div className="min-w-0">
          <PropRow icon={History} label="Не закрыта">
            <Select value={s.mode} onValueChange={(v) => s.setMode(v as "wait" | "skip")}>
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
    </div>
  );
}
