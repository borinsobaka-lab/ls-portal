/**
 * «Задачи» — список (план, 3.4, боль № 18): вкладки ролей («Все» — первая
 * и по умолчанию, «Делаю», «Помогаю», «Поручил», «Руковожу», «Наблюдаю»; в боковом
 * меню их нет — решение владельца 2026-12-17), по умолчанию — по сроку,
 * завершённые скрыты; фильтры (статус, срок, постановщик, исполнитель,
 * «Пункты на мне», поиск по номеру, названию и описанию) и группировка
 * (по проекту, исполнителю, статусу, сроку), порядок — полем «Порядок» или
 * нажатием на заголовок столбца — в адресе,
 * сохраняются своими фильтрами в меню. Задачи одной постановки «отдельно
 * каждому» — одной строкой-сводкой. Строка — карточка панелью справа
 * (`?task=`), список не теряется.
 */
import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Plus, Save } from "lucide-react";
import { toast } from "sonner";

import { AdminShell } from "@/components/admin-shell";
import { TableToolbar, ToolbarReset, ToolbarSearch } from "@/components/table-toolbar";
import { BulkBar } from "@/components/tasks/task-bulk";
import { taskFilterItems, useTaskFilterRefs } from "@/components/tasks/task-filters";
import { TaskModal } from "@/components/tasks/task-card";
import { TaskTable } from "@/components/tasks/task-table";
import { NewTaskDialog } from "@/components/tasks/task-form";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogForm,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Switch } from "@/components/ui/switch";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { hasRight } from "@/lib/admin-access";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import {
  taskAction,
  taskErrorText,
  useTaskClock,
  useTaskCounters,
  useTaskList,
} from "@/lib/tasks/data";
import {
  cleanFilters,
  hasExtraFilters,
  ROLE_TABS,
  taskColumnSort,
  toggleTaskSort,
} from "@/lib/tasks/logic";
import { remindRequired } from "@/lib/required-fields";
import { GROUP_OPTIONS } from "@/lib/tasks/search";
import { useTaskSelection } from "@/lib/tasks/selection";
import type { RoleTab, TaskFilters } from "@/lib/tasks/types";

export function TasksListPage({
  filters,
  task,
  onFilters,
  onTask,
}: {
  filters: TaskFilters;
  task: number | undefined;
  onFilters: (f: TaskFilters) => void;
  onTask: (n: number | undefined) => void;
}) {
  const access = useAdminAccess();
  const isAdmin = !!access && hasRight(access, "tasks.admin");
  const { tz } = useTaskClock();
  const [pages, setPages] = useState(1);
  const [creating, setCreating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [q, setQ] = useState(filters.q ?? "");
  const debounced = useDebouncedValue(q.trim(), 300);
  const effective = useMemo(
    () =>
      cleanFilters({
        ...filters,
        // В «Подчинённых» моя роль в задаче не выбирается.
        role: filters.team ? undefined : filters.role,
        q: debounced || undefined,
      }),
    [filters, debounced],
  );
  const { data, isPending, isFetching } = useTaskList(effective, pages);
  const rows = useMemo(() => data?.rows ?? [], [data]);
  // Выбраны только задачи, которые сейчас в списке: ушедшие под фильтр — нет.
  const selection = useTaskSelection();
  const selected = useMemo(
    () => rows.filter((r) => selection.ids.has(r.id)),
    [rows, selection.ids],
  );
  const set = (patch: Partial<TaskFilters>) => {
    setPages(1);
    onFilters(cleanFilters({ ...filters, q: debounced || undefined, ...patch }));
  };
  const role = filters.team ? "all" : (filters.role ?? "all");
  // Счётчики — на вкладках (в боковом меню ролей нет — решение владельца
  // 2026-12-17): у «Делаю» — просроченные, у «Поручил» — ждут проверки.
  const counters = useTaskCounters();
  const reviewOwn = counters.review_own ?? counters.review;
  const reviewLead = counters.review_lead ?? 0;
  // «Пункты на мне» и «Подчинённые» — виды списка, а не фильтры: «Сбросить» их не снимает.
  const filtered = hasExtraFilters({ ...effective, mine: undefined, team: undefined });
  const refs = useTaskFilterRefs();
  const title = filters.team
    ? "Подчинённые"
    : filters.mine
      ? role === "all"
        ? "Пункты на мне"
        : `Пункты на мне · ${ROLE_TABS.find((t) => t.key === role)?.title ?? ""}`
      : (ROLE_TABS.find((t) => t.key === role)?.title ?? "Задачи");

  return (
    <AdminShell
      title={title === "Все" ? "Задачи" : `Задачи: ${title.toLowerCase()}`}
      actions={
        <Button onClick={() => setCreating(true)}>
          <Plus className="size-4" /> Новая задача
        </Button>
      }
    >
      <div className="space-y-3">
        <TableToolbar
          sticky
          tabs={
            // «Подчинённые» — задачи людей, а не мои роли: вкладок ролей нет.
            filters.team ? undefined : (
              <SegmentedControl
                aria-label="Моя роль в задаче"
                value={role}
                // В «Пунктах на мне» вкладки сужают их же список по моей роли в
                // задаче — режим «Пункты на мне» не сбрасывается.
                onChange={(v: RoleTab) => set({ role: v === "all" ? undefined : v })}
                options={ROLE_TABS.map((t) => ({
                  value: t.key,
                  label: t.title,
                  // В «Пунктах на мне» чисел нет: они считают все мои задачи, а
                  // список здесь — только задачи с моим пунктом чек-листа.
                  count: filters.mine
                    ? undefined
                    : t.key === "do"
                      ? counters.overdue
                      : t.key === "assigned"
                        ? reviewOwn
                        : t.key === "lead"
                          ? reviewLead
                          : undefined,
                  countTitle:
                    t.key === "do"
                      ? "Просрочено у вас"
                      : t.key === "assigned" || t.key === "lead"
                        ? "Ждут вашей проверки"
                        : undefined,
                }))}
              />
            )
          }
        >
          <ToolbarSearch value={q} onChange={setQ} placeholder="Название, описание" />
          {taskFilterItems({
            filters,
            set,
            refs,
            id: "tasks",
            show: [
              "status",
              "deadline",
              "project",
              "tag",
              "sort",
              "group",
              "creator",
              "assignee",
              "done",
            ],
            // В одном проекте группировать по проекту нечего.
            groups: GROUP_OPTIONS.map((g) => g.key).filter(
              (k) => k !== "project" || !filters.project,
            ),
          })}
          {isAdmin && (
            <div className="flex h-10 items-center gap-2 px-1">
              <Switch
                id="tasks-all"
                checked={!!filters.all}
                onCheckedChange={(v) => set({ all: v || undefined })}
              />
              <Label htmlFor="tasks-all" className="cursor-pointer whitespace-nowrap">
                Все задачи портала
              </Label>
            </div>
          )}
          {hasExtraFilters(effective) && (
            <Button variant="ghost" size="sm" onClick={() => setSaving(true)}>
              <Save className="size-4" /> Сохранить фильтр
            </Button>
          )}
          <ToolbarReset
            active={filtered}
            onReset={() => {
              setQ("");
              setPages(1);
              onFilters(
                cleanFilters({ role: filters.role, mine: filters.mine, team: filters.team }),
              );
            }}
          />
        </TableToolbar>
        {/* Под плашкой: на телефоне она закреплена и должна стоять первой. */}
        {!filters.team && !filters.mine && (counters.overdue > 0 || counters.review > 0) && (
          <p className="rounded-lg border bg-background px-4 py-2.5 text-sm text-muted-foreground">
            Требует внимания:{" "}
            {counters.overdue > 0 && (
              <button
                type="button"
                className="tap-area relative font-medium text-destructive underline-offset-2 hover:underline"
                title="Показать просроченные задачи, где вы исполнитель"
                onClick={() => set({ role: "do", deadline: "overdue", status: undefined })}
              >
                просрочено у вас — {counters.overdue}
              </button>
            )}
            {counters.overdue > 0 && counters.review > 0 && " · "}
            {counters.review > 0 && (
              <button
                type="button"
                className="font-medium text-foreground underline-offset-2 hover:underline"
                title="Показать задачи, которые вам сдали на проверку"
                onClick={() =>
                  set({
                    // Есть и те и другие — «Все» со статусом «На проверке».
                    role: !reviewLead ? "assigned" : !reviewOwn ? "lead" : undefined,
                    status: ["review"],
                    deadline: undefined,
                  })
                }
              >
                ждут вашей проверки — {counters.review}
              </button>
            )}
            <span className="max-md:hidden">
              . Эти же числа — красным на вкладках «Делаю», «Поручил» и «Руковожу». Задача, сданная
              на проверку, просроченной не считается.
            </span>
          </p>
        )}

        {selected.length > 0 && <BulkBar tasks={selected} onClear={selection.clear} />}
        <TaskTable
          rows={rows}
          isPending={isPending}
          tz={tz}
          active={task}
          onOpen={onTask}
          selection={selection}
          groupBy={filters.group === "project" && filters.project ? undefined : filters.group}
          sort={taskColumnSort(filters)}
          onSort={(key) => set(toggleTaskSort(filters, key))}
          groupBatches={role === "assigned" || role === "all"}
          showProject={!filters.project}
          showAssignee={filters.mine || filters.team || role !== "do"}
          showCreator={filters.mine || filters.team || role !== "assigned"}
          empty={
            filtered
              ? "Под фильтр ничего не подошло."
              : filters.mine
                ? role === "all"
                  ? "Пунктов чек-листов, назначенных вам, сейчас нет."
                  : "Пунктов чек-листов, назначенных вам, в задачах с этой ролью нет."
                : role === "all"
                  ? "Задач нет. Новая — кнопкой «Новая задача»."
                  : `В «${title}» задач нет.`
          }
          footer={
            data?.hasMore && (
              <div className="border-t p-3 text-center">
                <Button
                  variant="outline"
                  disabled={isFetching}
                  onClick={() => setPages((p) => p + 1)}
                >
                  Показать ещё
                </Button>
              </div>
            )
          }
        />
      </div>

      <TaskModal number={task} onClose={() => onTask(undefined)} />
      <NewTaskDialog open={creating} onClose={() => setCreating(false)} />
      <SaveFilterDialog open={saving} filters={effective} onClose={() => setSaving(false)} />
    </AdminShell>
  );
}

function SaveFilterDialog({
  open,
  filters,
  onClose,
}: {
  open: boolean;
  filters: TaskFilters;
  onClose: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex flex-col gap-0 p-0 sm:max-w-md">
        {open && <SaveFilterForm filters={filters} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  );
}

function SaveFilterForm({ filters, onClose }: { filters: TaskFilters; onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <DialogForm
      onSubmit={async (form) => {
        if (!name.trim()) {
          setError("Назовите фильтр");
          return remindRequired(form, ["Название"]);
        }
        try {
          await taskAction(qc, "task_filter_save", {
            p_id: null,
            p_name: name.trim(),
            p_params: filters,
          });
          toast.success("Фильтр сохранён — он в меню раздела");
          onClose();
        } catch (e) {
          toast.error(taskErrorText(e));
        }
      }}
    >
      <DialogHeader className="border-b px-4 py-4 sm:px-6">
        <DialogTitle>Сохранить фильтр</DialogTitle>
      </DialogHeader>
      <DialogBody>
        <FormField label="Название" required error={error}>
          <Input
            autoFocus
            maxLength={60}
            value={name}
            placeholder="Например: Казань, просроченные"
            onChange={(e) => {
              setName(e.target.value);
              setError(null);
            }}
          />
        </FormField>
      </DialogBody>
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          Отмена
        </Button>
        <Button type="submit">Сохранить</Button>
      </DialogFooter>
    </DialogForm>
  );
}
