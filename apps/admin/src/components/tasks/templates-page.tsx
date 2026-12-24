/**
 * «Шаблоны» задач (решения владельца 2026-12-23, 2026-12-24): типовая задача,
 * которую ставят в два нажатия, — отсюда или кнопкой «Из шаблона» в любом окне
 * «Новая задача». Личный видит только автор, шаблон проекта — его участники
 * (правят владелец и модераторы), «для выбранных» — отделы, роли и люди,
 * «для всех» — все; последние два ведут люди с правом «Шаблоны задач для
 * всех». Карточками или списком, фильтры запоминаются. Форма —
 * template-form.tsx.
 */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { LayoutGrid, List, Plus } from "lucide-react";
import { toast } from "sonner";

import { useTargetName } from "@/components/access/reach-labels";
import { AdminShell } from "@/components/admin-shell";
import { useConfirm } from "@/components/confirm-dialog";
import { TableToolbar, ToolbarReset, ToolbarSearch } from "@/components/table-toolbar";
import { ProjectTag } from "@/components/tasks/task-bits";
import { NewTaskDialog } from "@/components/tasks/task-form";
import { TemplateCard, TemplateRow } from "@/components/tasks/template-card";
import { TemplateDialog } from "@/components/tasks/template-form";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { ReachPeopleContext } from "@/hooks/use-reach-result";
import { useRememberedState } from "@/hooks/use-remembered-state";
import { usePeople } from "@/lib/chats/people";
import { targetKey, type ReachTarget } from "@/lib/people-reach";
import { tagsQuery, taskAction, taskErrorText, templatesQuery } from "@/lib/tasks/data";
import {
  filterTemplates,
  NO_TEMPLATE_FILTERS,
  templateProject,
  templateScopeText,
  type TemplateFilters,
} from "@/lib/tasks/templates";
import type { ProjectBrief, TaskTemplate } from "@/lib/tasks/types";

const SCOPES: { value: TemplateFilters["scope"]; label: string; title?: string }[] = [
  { value: "all", label: "Все" },
  { value: "personal", label: "Личные", title: "Видите только вы" },
  { value: "project", label: "Проектов", title: "Для участников проекта" },
  { value: "custom", label: "Отделов и ролей", title: "Для выбранных отделов, ролей и людей" },
  { value: "shared", label: "Для всех" },
];
const ANY = "any";
/** Подписи целей берут имена людей из справочника — «Пользователи» не нужны. */
const NO_USERS = { users: undefined };

export function TemplatesPage() {
  return (
    <ReachPeopleContext.Provider value={NO_USERS}>
      <Page />
    </ReachPeopleContext.Provider>
  );
}

function Page() {
  const qc = useQueryClient();
  const { data = [], isPending } = useQuery(templatesQuery);
  const { data: allTags = [] } = useQuery(tagsQuery);
  const { name } = usePeople();
  const targetName = useTargetName();
  const { confirm, confirmDialog } = useConfirm();
  const [filters, setFilters] = useRememberedState<TemplateFilters>(
    "task-templates",
    "filters",
    NO_TEMPLATE_FILTERS,
  );
  const [view, setView] = useRememberedState<"cards" | "list">("task-templates", "view", "cards");
  const [q, setQ] = useState("");
  const [editing, setEditing] = useState<TaskTemplate | "new" | null>(null);
  const [using, setUsing] = useState<TaskTemplate | null>(null);
  const set = (p: Partial<TemplateFilters>) => setFilters((f) => ({ ...f, ...p }));

  // Варианты фильтров — из самих шаблонов: пустых нет, а выбранный остаётся,
  // даже если его шаблонов уже нет (иначе список пуст непонятно почему).
  const projects = new Map<string, ProjectBrief>();
  const targets = new Map<string, ReachTarget>();
  const authors = new Set<string>();
  const usedTags = new Set<string>();
  for (const t of data) {
    const p = templateProject(t);
    if (p) projects.set(p.id, p);
    for (const x of t.targets) if (x.type !== "user") targets.set(targetKey(x), x);
    if (t.created_by) authors.add(t.created_by);
    for (const g of t.task.tags ?? []) usedTags.add(g);
  }
  const selects: {
    key: "project" | "target" | "tag" | "author";
    label: string;
    any: string;
    options: { value: string; text: string; node?: React.ReactNode }[];
  }[] = [
    {
      key: "project",
      label: "Проект",
      any: "Все проекты",
      options: [...projects.values()].map((p) => ({
        value: p.id,
        text: p.title,
        node: <ProjectTag project={p} />,
      })),
    },
    {
      key: "target",
      label: "Отдел или роль",
      any: "Все отделы и роли",
      options: [...targets].map(([value, x]) => ({ value, text: targetName(x) })),
    },
    {
      key: "tag",
      label: "Тег",
      any: "Все теги",
      options: allTags
        .filter((g) => usedTags.has(g.id))
        .map((g) => ({ value: g.id, text: g.name })),
    },
    {
      key: "author",
      label: "Автор",
      any: "Все авторы",
      options: authors.size > 1 ? [...authors].map((id) => ({ value: id, text: name(id) })) : [],
    },
  ];
  const scopes = SCOPES.filter(
    (s) => s.value === "all" || s.value === filters.scope || data.some((t) => t.scope === s.value),
  );
  const rows = filterTemplates(data, filters, q);
  const filtered =
    !!q.trim() ||
    Object.entries(filters).some(([k, v]) => v !== NO_TEMPLATE_FILTERS[k as keyof TemplateFilters]);

  const remove = async (t: TaskTemplate) => {
    const ok = await confirm({
      title: `Удалить шаблон «${t.name}»?`,
      description:
        t.scope === "personal"
          ? "Задачи, поставленные по нему, останутся."
          : "Он пропадёт у всех, кому открыт. Задачи, поставленные по нему, останутся.",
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

  const Item = view === "cards" ? TemplateCard : TemplateRow;
  return (
    <AdminShell
      title="Шаблоны задач"
      actions={
        <Button onClick={() => setEditing("new")}>
          <Plus className="size-4" /> Новый шаблон
        </Button>
      }
    >
      <div className="space-y-4">
        <TableToolbar
          tabs={
            <div className="flex items-center justify-between gap-3">
              <SegmentedControl
                aria-label="Чьи шаблоны"
                value={filters.scope}
                onChange={(scope) => set({ scope })}
                options={scopes}
              />
              <SegmentedControl
                aria-label="Вид"
                iconOnly
                value={view}
                onChange={setView}
                options={[
                  { value: "cards", label: "Карточками", icon: LayoutGrid },
                  { value: "list", label: "Списком", icon: List },
                ]}
              />
            </div>
          }
        >
          <ToolbarSearch value={q} onChange={setQ} placeholder="Название, описание, задача" />
          {selects
            .filter((s) => s.options.length > 0 || filters[s.key])
            .map((s) => (
              <Select
                key={s.key}
                value={filters[s.key] || ANY}
                onValueChange={(v) => set({ [s.key]: v === ANY ? "" : v })}
              >
                <SelectTrigger className="w-48" aria-label={s.label}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ANY}>{s.any}</SelectItem>
                  {[...s.options]
                    .sort((a, b) => a.text.localeCompare(b.text, "ru"))
                    .map((o) => (
                      <SelectItem key={o.value} value={o.value}>
                        {o.node ?? o.text}
                      </SelectItem>
                    ))}
                  {filters[s.key] && !s.options.some((o) => o.value === filters[s.key]) && (
                    <SelectItem value={filters[s.key]}>Больше не используется</SelectItem>
                  )}
                </SelectContent>
              </Select>
            ))}
          <ToolbarReset
            active={filtered}
            onReset={() => {
              setQ("");
              setFilters(NO_TEMPLATE_FILTERS);
            }}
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
          <div
            className={
              view === "cards"
                ? "grid gap-4 sm:grid-cols-2 xl:grid-cols-3"
                : "divide-y rounded-lg border bg-background"
            }
          >
            {rows.map((t) => (
              <Item
                key={t.id}
                t={t}
                audience={
                  t.scope === "custom"
                    ? `Для: ${t.targets.map(targetName).join(", ") || "никого — отдел или роль удалены"}`
                    : templateScopeText(t)
                }
                tags={allTags.filter((g) => t.task.tags?.includes(g.id))}
                onUse={() => setUsing(t)}
                onEdit={() => setEditing(t)}
                onDelete={() => void remove(t)}
              />
            ))}
          </div>
        )}
      </div>
      <NewTaskDialog open={!!using} template={using ?? undefined} onClose={() => setUsing(null)} />
      <TemplateDialog editing={editing} onClose={() => setEditing(null)} />
      {confirmDialog}
    </AdminShell>
  );
}
