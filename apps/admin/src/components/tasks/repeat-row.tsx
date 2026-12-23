/**
 * «Повтор» в карточке задачи (решение владельца 2026-12-24): расписание, по
 * которому она ставится. Постановщик меняет его здесь же или включает повтор
 * обычной задаче — она становится первой, следующие ставит сервер.
 */
import { lazy, Suspense, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Repeat } from "lucide-react";

import { PropRow } from "@/components/tasks/task-bits";
import { recurrencesQuery, useTaskClock, useWorkCalendar } from "@/lib/tasks/data";
import { recurrenceText } from "@/lib/tasks/logic";
import { deadlineOffset, templateFromTask } from "@/lib/tasks/templates";
import type { Recurrence, TaskFull } from "@/lib/tasks/types";

const RecurrenceDialog = lazy(() =>
  import("@/components/tasks/recurrence-dialog").then((m) => ({ default: m.RecurrenceDialog })),
);

export function RepeatRow({ task, me }: { task: TaskFull; me: string }) {
  const { tz } = useTaskClock();
  const calendar = useWorkCalendar(tz);
  const { data } = useQuery({ ...recurrencesQuery, enabled: !!task.recurrence_id });
  const [editing, setEditing] = useState<Partial<Recurrence> | null>(null);
  const rec = task.recurrence_id ? data?.find((r) => r.id === task.recurrence_id) : undefined;
  const creator = task.members.some((m) => m.role === "creator" && m.user_id === me);
  const open = task.status !== "done" && task.status !== "cancelled";
  if (!task.recurrence_id && (!creator || !open || task.parent_id)) return null;
  const text = rec
    ? `${recurrenceText(rec.rule, rec.at_time)}${rec.active ? "" : " · выключен"}`
    : "Регулярная задача";
  const edit = rec ? rec.mine : !task.recurrence_id;
  return (
    <PropRow icon={Repeat} label="Повтор">
      {edit ? (
        <button
          type="button"
          className="-mx-2 min-h-8 rounded-md px-2 py-1 text-left text-sm hover:bg-muted"
          title={rec ? "Изменить расписание" : "Ставить такую задачу по расписанию"}
          onClick={() =>
            setEditing(
              rec ?? {
                task: {
                  ...templateFromTask(task),
                  ...deadlineOffset(task.deadline, new Date(task.created_at), tz, calendar),
                },
              },
            )
          }
        >
          {task.recurrence_id ? text : <span className="text-muted-foreground">Не повторять</span>}
        </button>
      ) : (
        <span className="text-sm">{text}</span>
      )}
      {editing && (
        <Suspense fallback={null}>
          <RecurrenceDialog
            open
            initial={editing}
            firstTasks={editing.id ? undefined : [task.id]}
            onClose={() => setEditing(null)}
          />
        </Suspense>
      )}
    </PropRow>
  );
}
