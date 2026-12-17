/**
 * История задачи (план, 4.7): кто, что, когда, было → стало, причина.
 * Комментарии — отдельная вкладка (components/tasks/task-comments.tsx).
 */
import { Loader2 } from "lucide-react";

import { PersonLine } from "@/components/tasks/task-bits";
import { usePeople } from "@/lib/chats/people";
import { formatDateTime } from "@/lib/format";
import { useTaskHistory } from "@/lib/tasks/data";
import { eventText } from "@/lib/tasks/logic";
import type { TaskFull } from "@/lib/tasks/types";

export function TaskHistory({ task, tz }: { task: TaskFull; tz: string }) {
  const { name } = usePeople();
  const { data, isPending } = useTaskHistory(task.id);
  if (isPending)
    return (
      <div className="flex h-24 items-center justify-center">
        <Loader2 className="size-5 animate-spin text-muted-foreground" />
      </div>
    );
  return (
    <ol className="space-y-3">
      {(data ?? []).map((e) => (
        <li key={e.id} className="flex gap-3 text-sm">
          <span className="w-32 shrink-0 text-xs text-muted-foreground tabular-nums">
            {formatDateTime(e.created_at)}
          </span>
          <span className="min-w-0 flex-1">
            <PersonLine id={e.actor_id} size="xs" className="mr-1 align-middle font-medium" />
            <span className="align-middle">{eventText(e, name, tz)}</span>
            {e.reason && (
              <span className="mt-1 block rounded-md bg-muted/60 px-2 py-1 text-muted-foreground">
                {e.reason}
              </span>
            )}
          </span>
        </li>
      ))}
    </ol>
  );
}
