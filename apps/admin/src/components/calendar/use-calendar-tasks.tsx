/**
 * Задачи справа от сетки «Календаря» (`tasks-panel.tsx`): списки «Без срока» и
 * «Просрочены» и перенос на сетку. Правила срока — как в карточке задачи:
 * поставленную другим исполнитель переносит с причиной.
 */
import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { AskTextDialog, type Ask } from "@/components/tasks/task-card-parts";
import { putTaskOnGrid, refreshOverlays } from "@/lib/calendar/data";
import { dropDeadline } from "@/lib/calendar/logic";
import {
  BOARD_PAGES,
  projectsQuery,
  taskErrorText,
  updateTask,
  useTaskClock,
  useTaskList,
} from "@/lib/tasks/data";
import { formatDeadline, taskPerms } from "@/lib/tasks/logic";
import type { TaskFilters, TaskRow } from "@/lib/tasks/types";

/** «На проверке» сюда не входят: задачу уже сдали. */
const OPEN: TaskFilters = { role: "do", status: ["new", "in_progress", "deferred"] };
const NO_DEADLINE: TaskFilters = { ...OPEN, deadline: "none", sort: "urgent" };
const OVERDUE: TaskFilters = { ...OPEN, deadline: "overdue" };

export type TaskBucket = { rows: TaskRow[]; count: string; empty: boolean; loading: boolean };

function useBucket(
  filters: TaskFilters,
  enabled: boolean,
  moved: ReadonlyMap<string, string>,
): TaskBucket {
  const { data, isPending } = useTaskList(filters, BOARD_PAGES, enabled);
  return useMemo(() => {
    // Только что перетащенная: до свежего списка с сервера её здесь уже нет.
    const rows = (data?.rows ?? []).filter((t) => moved.get(t.id) !== t.updated_at);
    return {
      rows,
      count: `${rows.length}${data?.hasMore ? "+" : ""}`,
      empty: rows.length === 0,
      loading: isPending,
    };
  }, [data, isPending, moved]);
}

/** Списки панели и перенос задачи на сетку. `onPlaced` — срок встал на сетку. */
export function useCalendarTasks(enabled: boolean, onPlaced: () => void) {
  const qc = useQueryClient();
  const { tz, workdayEnd } = useTaskClock();
  /** Задача → её `updated_at` в момент переноса. */
  const [moved, setMoved] = useState<ReadonlyMap<string, string>>(new Map());
  const [ask, setAsk] = useState<Ask | null>(null);
  const none = useBucket(NO_DEADLINE, enabled, moved);
  const overdue = useBucket(OVERDUE, enabled, moved);

  const place = async (task: TaskRow, deadline: Date, reason?: string) => {
    const iso = deadline.toISOString();
    setMoved((m) => new Map(m).set(task.id, task.updated_at));
    onPlaced();
    try {
      await putTaskOnGrid(qc, {
        number: task.number,
        title: task.title,
        deadline: iso,
        status: task.status,
        urgent: task.urgent,
      });
      await updateTask(qc, task, { deadline: iso }, reason);
      toast.success(`Срок: ${formatDeadline(iso, tz)}`);
    } catch (e) {
      setMoved((m) => {
        const next = new Map(m);
        next.delete(task.id);
        return next;
      });
      void refreshOverlays(qc);
      toast.error(taskErrorText(e));
      throw e;
    }
  };

  const onDrop = async (number: number, wall: Date, allDay: boolean) => {
    const task = [...none.rows, ...overdue.rows].find((t) => t.number === number);
    if (!task) return;
    const deadline = dropDeadline(wall, allDay, tz, workdayEnd);
    if (!deadline) {
      toast.error("Это время уже прошло — выберите время позже");
      return;
    }
    // Правило срока — у проекта (без проекта — с причиной); последнее слово у базы.
    let rule: string | undefined;
    if (task.project_id && !taskPerms(task).boss) {
      const projects = await qc.ensureQueryData(projectsQuery).catch(() => []);
      rule = projects.find((p) => p.id === task.project_id)?.deadline_rule;
    }
    const may = taskPerms({ ...task, deadline_rule: rule }).deadline;
    if (!may) {
      toast.error("В этом проекте срок меняет только постановщик");
      return;
    }
    if (may === "free") {
      await place(task, deadline).catch(() => {});
      return;
    }
    setAsk({
      title: task.deadline ? "Перенести срок" : "Поставить срок",
      description: `«${task.title}» — новый срок: ${formatDeadline(deadline.toISOString(), tz)}. Задачу поставил другой человек: он увидит причину в истории и в уведомлении.`,
      label: "Причина",
      required: true,
      confirm: task.deadline ? "Перенести" : "Поставить",
      run: (text) => place(task, deadline, text),
    });
  };

  return {
    none,
    overdue,
    tz,
    onDrop: (number: number, wall: Date, allDay: boolean) => void onDrop(number, wall, allDay),
    dialog: <AskTextDialog ask={ask} onClose={() => setAsk(null)} />,
  };
}
