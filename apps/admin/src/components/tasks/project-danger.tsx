/**
 * Архив и удаление проекта: кнопки внизу «Настроек» и само удаление с
 * подтверждением — общее с меню проекта в боковой панели (`tasks-menu.tsx`).
 */
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { useConfirm } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { invalidateTasks, taskAction, taskErrorText } from "@/lib/tasks/data";
import type { Project } from "@/lib/tasks/types";

/** Удалить проект может только его владелец. */
export const canDeleteProject = (p: Project) => p.my_role === "owner";

export function useDeleteProject() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const router = useRouter();
  const { confirm, confirmDialog } = useConfirm();
  const remove = async (project: Project) => {
    const ok = await confirm({
      title: `Удалить проект «${project.title}»?`,
      description:
        "Удалятся все задачи проекта — с файлами, чек-листами, историей и обсуждениями, — шаблоны, регулярные задачи и чат проекта, у всех. Вернуть нельзя. Чтобы сохранить задачи, отправьте проект в архив.",
      confirmLabel: "Удалить проект",
    });
    if (!ok) return;
    try {
      await taskAction(qc, "task_project_delete", { p_project: project.id });
      void invalidateTasks(qc);
      void qc.invalidateQueries({ queryKey: ["chat_list"] });
      // Открыта страница другого раздела или проекта — остаёмся на ней.
      if (router.state.location.pathname === `/tasks/projects/${project.id}`)
        void navigate({ to: "/tasks" });
    } catch (e) {
      toast.error(taskErrorText(e));
    }
  };
  return { remove, confirmDialog };
}

export function ProjectDangerZone({ project }: { project: Project }) {
  const qc = useQueryClient();
  const { remove, confirmDialog } = useDeleteProject();
  return (
    <section className="flex flex-wrap gap-2">
      <Button
        variant="outline"
        onClick={() =>
          void taskAction(qc, "task_project_archive", {
            p_project: project.id,
            p_archived: !project.archived_at,
          })
            .then(() =>
              toast.success(project.archived_at ? "Проект возвращён из архива" : "Проект в архиве"),
            )
            .catch((e) => toast.error(taskErrorText(e)))
        }
      >
        {project.archived_at ? "Вернуть из архива" : "В архив"}
      </Button>
      {canDeleteProject(project) && (
        <Button
          variant="ghost"
          className="text-destructive hover:text-destructive"
          onClick={() => void remove(project)}
        >
          Удалить проект
        </Button>
      )}
      {confirmDialog}
    </section>
  );
}
