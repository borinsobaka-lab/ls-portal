/**
 * «Шаблоны» задач (решение владельца 2026-12-23): типовая задача, которую
 * ставят в два нажатия, — отсюда или кнопкой «Из шаблона» в любом окне
 * «Новая задача». Личный видит только автор, шаблон проекта — его участники
 * (правят владелец и модераторы), общий — все (правит «Администратор
 * задач»). Поля — те же, что у регулярной (task-draft-fields.tsx).
 */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ClipboardList, Loader2, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { AdminShell } from "@/components/admin-shell";
import { useConfirm } from "@/components/confirm-dialog";
import { TableToolbar, ToolbarSearch } from "@/components/table-toolbar";
import { ProjectTag, TASK_SECTION } from "@/components/tasks/task-bits";
import { TaskDraftDetails, TaskDraftMain } from "@/components/tasks/task-draft-fields";
import { useTaskDraft } from "@/components/tasks/use-task-draft";
import { NewTaskDialog } from "@/components/tasks/task-form";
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
import { FormField, InfoNote } from "@/components/ui/form-field";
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
import { useRememberedState } from "@/hooks/use-remembered-state";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { useStaffProfile } from "@/hooks/use-staff-profile";
import { hasRight } from "@/lib/admin-access";
import { usePeople } from "@/lib/chats/people";
import { projectsQuery, taskAction, taskErrorText, templatesQuery } from "@/lib/tasks/data";
import { matchTemplate, templateScopeText, whoText } from "@/lib/tasks/templates";
import type { TaskTemplate } from "@/lib/tasks/types";
import { cn } from "@/lib/utils";

type ScopeFilter = "all" | TaskTemplate["scope"];

const SCOPES: { value: ScopeFilter; label: string }[] = [
  { value: "all", label: "Все" },
  { value: "personal", label: "Личные" },
  { value: "project", label: "Проектов" },
  { value: "shared", label: "Общие" },
];

export function TemplatesPage() {
  const qc = useQueryClient();
  const { name } = usePeople();
  const { data = [], isPending } = useQuery(templatesQuery);
  const { confirm, confirmDialog } = useConfirm();
  const [scope, setScope] = useRememberedState<ScopeFilter>("task-templates", "scope", "all");
  const [q, setQ] = useState("");
  const [editing, setEditing] = useState<TaskTemplate | "new" | null>(null);
  const [using, setUsing] = useState<TaskTemplate | null>(null);
  const rows = data.filter((t) => (scope === "all" || t.scope === scope) && matchTemplate(t, q));

  const remove = async (t: TaskTemplate) => {
    const ok = await confirm({
      title: `Удалить шаблон «${t.name}»?`,
      description: "Задачи, поставленные по нему, останутся.",
      confirmLabel: "Удалить",
    });
    if (!ok) return;
    try {
      await taskAction(qc, "task_template_delete", { p_id: t.id });
      toast.success("Шаблон удалён");
    } catch (e) {
      toast.error(taskErrorText(e));
    }
  };

  return (
    <AdminShell
      title="Шаблоны задач"
      dock
      actions={
        <Button onClick={() => setEditing("new")}>
          <Plus className="size-4" /> Новый шаблон
        </Button>
      }
    >
      <div className="space-y-4">
        <InfoNote variant="help">
          Типовую задачу заполните один раз — дальше ставьте её отсюда или кнопкой «Из шаблона» в
          любом окне «Новая задача». Готовую задачу можно сохранить шаблоном из её карточки.
        </InfoNote>
        <TableToolbar>
          <ToolbarSearch value={q} onChange={setQ} placeholder="Название шаблона или задачи" />
          <SegmentedControl
            aria-label="Чьи шаблоны"
            value={scope}
            onChange={setScope}
            options={SCOPES}
          />
        </TableToolbar>
        {isPending ? (
          <Skeleton className="h-40 w-full" />
        ) : rows.length === 0 ? (
          <p className="rounded-lg border border-dashed bg-background px-4 py-10 text-center text-sm text-muted-foreground">
            {data.length === 0
              ? "Шаблонов пока нет. Например: «Открытие клуба» с чек-листом или «Отчёт за месяц»."
              : "По этим фильтрам шаблонов нет"}
          </p>
        ) : (
          <div className="divide-y rounded-lg border bg-background">
            {rows.map((t) => (
              <div key={t.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <div className="min-w-0 flex-1 basis-60">
                  <div className="flex flex-wrap items-center gap-2 font-medium">
                    {t.name}
                    {t.project ? (
                      <ProjectTag
                        project={t.project}
                        className="text-sm font-normal text-muted-foreground"
                      />
                    ) : (
                      <span className="text-xs font-normal text-muted-foreground">
                        {templateScopeText(t)}
                      </span>
                    )}
                  </div>
                  {t.task.title !== t.name && <div className="text-sm">{t.task.title}</div>}
                  <div className="text-sm text-muted-foreground">
                    {whoText(t.task, name, "Исполнитель не выбран")}
                  </div>
                </div>
                <div className="ml-auto flex items-center gap-1">
                  <Button variant="outline" onClick={() => setUsing(t)}>
                    <ClipboardList className="size-4" /> Поставить задачу
                  </Button>
                  {t.can_edit && (
                    <>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label="Изменить шаблон"
                        onClick={() => setEditing(t)}
                      >
                        <Pencil className="size-4" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label="Удалить шаблон"
                        onClick={() => void remove(t)}
                      >
                        <Trash2 className="size-4" />
                      </Button>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
      <NewTaskDialog open={!!using} template={using ?? undefined} onClose={() => setUsing(null)} />
      <Dialog open={!!editing} onOpenChange={(o) => !o && setEditing(null)}>
        <DialogContent className="flex max-h-[92dvh] flex-col gap-0 p-0 sm:max-w-4xl">
          {editing && (
            <TemplateForm
              key={editing === "new" ? "new" : editing.id}
              initial={editing === "new" ? null : editing}
              onClose={() => setEditing(null)}
            />
          )}
        </DialogContent>
      </Dialog>
      {confirmDialog}
    </AdminShell>
  );
}

function TemplateForm({ initial, onClose }: { initial: TaskTemplate | null; onClose: () => void }) {
  const qc = useQueryClient();
  const { data: profile } = useStaffProfile();
  const access = useAdminAccess();
  const { data: projects = [] } = useQuery(projectsQuery);
  const draft = useTaskDraft(initial?.task ?? { title: "" });
  const [name, setName] = useState(initial?.name ?? "");
  const [scope, setScope] = useState<TaskTemplate["scope"]>(initial?.scope ?? "personal");
  const [projectId, setProjectId] = useState(initial?.project_id ?? "");
  const [saving, setSaving] = useState(false);
  const admin = hasRight(access, "tasks.admin");
  // Шаблон проекта ведут его владелец и модераторы.
  const managed = projects.filter(
    (p) =>
      !p.archived_at &&
      (admin || p.my_role === "owner" || p.my_role === "moderator" || p.id === initial?.project_id),
  );
  const scopes = [
    { value: "personal" as const, label: "Только мне" },
    ...(managed.length > 0 ? [{ value: "project" as const, label: "Проекту" }] : []),
    ...(admin ? [{ value: "shared" as const, label: "Всем" }] : []),
  ];

  const submit = async () => {
    const task = draft.build();
    if (!task) return;
    if (scope === "project" && !projectId) return void toast.info("Выберите проект шаблона");
    setSaving(true);
    try {
      await taskAction(qc, "task_template_save", {
        p_id: initial?.id ?? null,
        p: {
          name: (name.trim() || task.title).slice(0, 120),
          scope,
          project_id: scope === "project" ? projectId : null,
          task,
        },
      });
      toast.success("Шаблон сохранён");
      onClose();
    } catch (e) {
      toast.error(taskErrorText(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <DialogForm onSubmit={() => void submit()}>
      <DialogHeader className="border-b px-4 py-4 sm:px-6">
        <DialogTitle>{initial ? "Шаблон задачи" : "Новый шаблон"}</DialogTitle>
        <DialogDescription>
          Заполните то, что в задаче всегда одинаково. При постановке всё можно поменять.
        </DialogDescription>
      </DialogHeader>
      <DialogBody className="py-5">
        <div className="divide-y">
          <section className={cn(TASK_SECTION, "grid grid-cols-1 gap-4 sm:grid-cols-2")}>
            <FormField label="Название шаблона" hint="Пусто — как у задачи">
              <Input
                autoFocus
                value={name}
                maxLength={120}
                placeholder="Например: открытие клуба"
                onChange={(e) => setName(e.target.value)}
              />
            </FormField>
            {scopes.length > 1 && (
              <FormField label="Кому доступен">
                <SegmentedControl
                  aria-label="Кому доступен"
                  fullWidth
                  value={scope}
                  onChange={setScope}
                  options={scopes}
                />
              </FormField>
            )}
            {scope === "project" && (
              <FormField label="Проект" required hint="Задачи шаблона ставятся в этот проект">
                <Select value={projectId} onValueChange={setProjectId}>
                  <SelectTrigger>
                    <SelectValue placeholder="Выберите проект" />
                  </SelectTrigger>
                  <SelectContent>
                    {managed.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        <ProjectTag project={p} />
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </FormField>
            )}
          </section>
          <TaskDraftMain
            draft={draft}
            me={profile?.id ?? ""}
            autoFocus={false}
            lockedProject={scope === "project"}
          />
          <TaskDraftDetails draft={draft} id="template-description" />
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
