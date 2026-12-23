/**
 * Срок «задачи впрок» (регулярной и шаблона): сколько дней даётся на
 * выполнение — готовыми вариантами, и до какого времени. Даты здесь нет: у
 * каждой поставленной задачи срок свой (решение владельца 2026-12-23).
 */
import { useState } from "react";

import type { TaskDraft } from "@/components/tasks/use-task-draft";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useTaskClock } from "@/lib/tasks/data";
import { hhmm } from "@/lib/tasks/logic";
import { offsetText } from "@/lib/tasks/templates";
import { cn } from "@/lib/utils";

const PRESETS = ["0", "1", "2", "3", "5", "10"];

const presetText = (d: string) =>
  d === "0"
    ? "В тот же день"
    : d === "1"
      ? "На следующий рабочий день"
      : offsetText(Number(d)).replace(/^ч/, "Ч");

export function DraftDeadline({ draft, className }: { draft: TaskDraft; className?: string }) {
  const { workdayEnd } = useTaskClock();
  const { days, setDays, deadlineTime, setDeadlineTime } = draft;
  const [other, setOther] = useState(days !== "" && !PRESETS.includes(days));
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <Select
        value={other ? "other" : days === "" ? "none" : days}
        onValueChange={(v) => {
          setOther(v === "other");
          if (v === "other") setDays(days || "4");
          else setDays(v === "none" ? "" : v);
        }}
      >
        <SelectTrigger aria-label="Срок выполнения" className={cn("w-64 max-w-full", className)}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="none">Без срока</SelectItem>
          {PRESETS.map((d) => (
            <SelectItem key={d} value={d}>
              {presetText(d)}
            </SelectItem>
          ))}
          <SelectItem value="other">Другое число дней…</SelectItem>
        </SelectContent>
      </Select>
      {other && (
        <span className="inline-flex items-center gap-2">
          <Input
            type="number"
            min={0}
            max={365}
            value={days}
            aria-label="Сколько рабочих дней на выполнение"
            className={cn("w-20", className)}
            onChange={(e) => setDays(e.target.value)}
          />
          <span className="text-muted-foreground">раб. дн.</span>
        </span>
      )}
      {(other || days !== "") && (
        <span className="inline-flex items-center gap-2">
          <span className="text-muted-foreground">до</span>
          <Input
            type="time"
            value={deadlineTime || hhmm(workdayEnd)}
            aria-label="До какого времени выполнить"
            className={cn("w-32", className)}
            onChange={(e) => setDeadlineTime(e.target.value)}
          />
        </span>
      )}
    </div>
  );
}
