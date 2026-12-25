import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import type { useConfirm } from "@/components/confirm-dialog";
import { deleteTask, taskErrorText } from "@/lib/tasks/data";
import type { TaskRow } from "@/lib/tasks/types";

/**
 * «Удалить» задачу — в карточке и в меню карточки на досках: вопрос, запись,
 * сообщение. Удаляет только постановщик (решение владельца 2026-12-25);
 * последнее слово — у базы (`task_delete`). true — задачи больше нет.
 */
export function useDeleteTask(confirm: ReturnType<typeof useConfirm>["confirm"]) {
  const qc = useQueryClient();
  return async (task: Pick<TaskRow, "id" | "number" | "title">): Promise<boolean> => {
    const ok = await confirm({
      title: `Удалить задачу «${task.title}»?`,
      description:
        "Задача удалится у всех участников вместе с комментариями, файлами и историей — вернуть её будет нельзя. Если задача просто больше не нужна, её можно отменить в карточке.",
      confirmLabel: "Удалить",
    });
    if (!ok) return false;
    try {
      await deleteTask(qc, task);
      toast.success("Задача удалена");
      return true;
    } catch (e) {
      toast.error(taskErrorText(e));
      return false;
    }
  };
}
