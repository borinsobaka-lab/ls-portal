/**
 * Меню раздела «Задачи» в боковой панели: «Список» (счётчик — просроченные
 * и ждущие моей проверки; роли — вкладками над списком), «Мой план»,
 * «Пункты на мне», «Регулярные», «Шаблоны»; блок «Аналитика» — «Подчинённые» (руководителю;
 * решение владельца 2026-12-18); «Проекты» — все видимые проекты и «Новый
 * проект» (страницы «Все проекты» нет, решение владельца 2026-12-18), архив
 * проектов — отдельным блоком; строка проекта закрашена его цветом, порядок —
 * свой у каждого: нажать, удержать и перетащить (hooks/use-press-sort.ts) или
 * «Выше» / «Ниже» в меню правой кнопки, там же «Изменить» и «Удалить» (решение
 * владельца 2026-12-25); сохранённые фильтры (правой кнопкой — удалить).
 */
import { Link, useRouterState } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ComponentProps } from "react";
import { toast } from "sonner";

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { markIcon } from "@/components/mark-icon";
import type { NavIcon } from "@/components/nav-icon";
import {
  ChecklistMinimalistic,
  ClipboardCheck,
  ClipboardList,
  Structure,
  Widget3,
} from "@/components/nav-icons";
import { AddCircle, Filter, NotesMinimalistic, Repeat } from "@/components/nav-icons-more";
import {
  SidebarNavButton,
  SidebarNavContent,
  SidebarNavGroup,
  SIDEBAR_NAV_LINK_CLASS,
} from "@/components/sidebar-nav";
import {
  canDeleteProject,
  ProjectDangerZone,
  useDeleteProject,
} from "@/components/tasks/project-danger";
import { NewProjectDialog, ProjectSettingsDialog } from "@/components/tasks/project-form";
import { SidebarContent, SidebarMenuItem } from "@/components/ui/sidebar";
import { usePressSort } from "@/hooks/use-press-sort";
import { TASKS_URL } from "@/lib/nav-sections";
import { moveItem } from "@/lib/press-sort";
import {
  projectsQuery,
  reorderProjects,
  taskAction,
  taskErrorText,
  taskFiltersQuery,
  useTaskCounters,
} from "@/lib/tasks/data";
import { cleanFilters } from "@/lib/tasks/logic";
import type { Project, TaskFilters } from "@/lib/tasks/types";
import { cn } from "@/lib/utils";

/** Проект без цвета (старые) — серый. */
const NO_COLOR = "#94a3b8";

const same = (a: TaskFilters, b: TaskFilters) =>
  JSON.stringify(cleanFilters(a), Object.keys(cleanFilters(a)).sort()) ===
  JSON.stringify(cleanFilters(b), Object.keys(cleanFilters(b)).sort());

function MenuLink({
  to,
  search,
  icon,
  title,
  active,
  count,
  countTitle,
  urgent,
  onNavigate,
  ...item
}: Omit<ComponentProps<typeof SidebarMenuItem>, "title"> & {
  to: string;
  search?: TaskFilters;
  icon: NavIcon;
  title: string;
  active: boolean;
  count?: number;
  /** Что считает счётчик — подсказкой при наведении. */
  countTitle?: string;
  urgent?: boolean;
  onNavigate?: () => void;
}) {
  // Остальные свойства — строке меню: так её оборачивает ContextMenuTrigger.
  return (
    <SidebarMenuItem {...item}>
      <SidebarNavButton active={active}>
        <Link to={to} search={search ?? {}} onClick={onNavigate} className={SIDEBAR_NAV_LINK_CLASS}>
          <SidebarNavContent
            icon={icon}
            active={active}
            title={title}
            badge={count}
            badgeTitle={countTitle}
            badgeTone={urgent ? "urgent" : "quiet"}
          />
        </Link>
      </SidebarNavButton>
    </SidebarMenuItem>
  );
}

export function TasksMenu({ onNavigate }: { onNavigate?: () => void }) {
  const qc = useQueryClient();
  const counters = useTaskCounters();
  const { data: saved = [] } = useQuery(taskFiltersQuery);
  const { data: projects = [] } = useQuery(projectsQuery);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const { remove, confirmDialog } = useDeleteProject();
  // Отдельной страницы «Все проекты» нет (решение владельца 2026-12-18):
  // в меню — все видимые проекты (мои и открытые), архивные — блоком ниже.
  const active = projects.filter((p) => !p.archived_at);
  const archived = projects.filter((p) => p.archived_at);
  const edited = projects.find((p) => p.id === editing && p.can_manage);
  const activeIds = active.map((p) => p.id);
  const reorder = (ids: string[]) =>
    void reorderProjects(qc, ids).catch((e) => toast.error(taskErrorText(e)));
  const sort = usePressSort<HTMLDivElement>(activeIds, reorder);
  const location = useRouterState({ select: (s) => s.location });
  const onList = location.pathname === TASKS_URL || location.pathname === `${TASKS_URL}/`;
  const search = (location.search ?? {}) as TaskFilters & { task?: number };
  const { task: _task, ...current } = search;
  void _task;
  // «Список» подсвечен на любой вкладке роли и с фильтрами поверх неё —
  // кроме «Пунктов на мне», «Подчинённых» и своего сохранённого фильтра.
  // Роли («Делаю», «Поручил»…) — только вкладками над списком (решение
  // владельца 2026-12-17: в меню они повторяли вкладки).
  const savedActive = onList && saved.some((f) => same(current, f.params));
  const listActive = onList && !current.mine && !current.team && !savedActive;

  const projectItem = (p: Project) => {
    const on = location.pathname === `/tasks/projects/${p.id}`;
    const color = p.color ?? NO_COLOR;
    // Архивные не двигают: там порядок — по дате архива.
    const index = activeIds.indexOf(p.id);
    const sortable = index >= 0;
    const lifted = sort.draggingId === p.id;
    const canDelete = canDeleteProject(p);
    const item = (
      <SidebarMenuItem
        key={p.id}
        {...(sortable ? sort.itemProps(p.id) : {})}
        className={cn("chat-touch-menu", lifted && "rounded-md shadow-lg")}
      >
        <SidebarNavButton
          active={on}
          className={cn(!p.my_role && "text-white/60", lifted && "cursor-grabbing bg-neutral-700!")}
          style={
            lifted
              ? undefined
              : { background: `color-mix(in srgb, ${color} ${on ? 38 : 18}%, transparent)` }
          }
        >
          <Link
            to="/tasks/projects/$projectId"
            params={{ projectId: p.id }}
            onClick={onNavigate}
            className={SIDEBAR_NAV_LINK_CLASS}
            title={p.my_role ? undefined : "Открытый проект — вы не участник"}
          >
            <SidebarNavContent
              icon={markIcon(p.icon)}
              color={color}
              active={on}
              title={p.title}
              badge={p.my_role ? p.overdue_count : undefined}
            />
          </Link>
        </SidebarNavButton>
      </SidebarMenuItem>
    );
    if (!sortable && !p.can_manage && !canDelete) return item;
    return (
      <ContextMenu key={p.id} onOpenChange={(open) => open && sort.cancel()}>
        <ContextMenuTrigger asChild>{item}</ContextMenuTrigger>
        <ContextMenuContent className="w-48">
          {p.can_manage && (
            <ContextMenuItem onSelect={() => setEditing(p.id)}>Изменить</ContextMenuItem>
          )}
          {sortable && (
            <>
              <ContextMenuItem
                disabled={index === 0}
                onSelect={() => reorder(moveItem(activeIds, index, index - 1))}
              >
                Выше
              </ContextMenuItem>
              <ContextMenuItem
                disabled={index === activeIds.length - 1}
                onSelect={() => reorder(moveItem(activeIds, index, index + 1))}
              >
                Ниже
              </ContextMenuItem>
            </>
          )}
          {canDelete && (
            <>
              <ContextMenuSeparator />
              <ContextMenuItem className="text-destructive" onSelect={() => void remove(p)}>
                Удалить проект
              </ContextMenuItem>
            </>
          )}
        </ContextMenuContent>
      </ContextMenu>
    );
  };

  return (
    <SidebarContent ref={sort.listRef} aria-label="Задачи" className="sidebar-scroll gap-1">
      <SidebarNavGroup id="tasks-views" label="Вид">
        <MenuLink
          to={TASKS_URL}
          icon={ClipboardList}
          title="Список"
          active={listActive}
          count={counters.overdue + counters.review}
          countTitle="Просрочено у вас и ждут вашей проверки"
          urgent
          onNavigate={onNavigate}
        />
        <MenuLink
          to="/tasks/plan"
          icon={Widget3}
          title="Мой план"
          active={location.pathname.startsWith("/tasks/plan")}
          onNavigate={onNavigate}
        />
        <MenuLink
          to="/tasks/assigned"
          icon={ClipboardCheck}
          title="Мои поручения"
          active={location.pathname.startsWith("/tasks/assigned")}
          count={counters.review_own ?? counters.review}
          countTitle="Ждут вашей проверки"
          urgent
          onNavigate={onNavigate}
        />
        <MenuLink
          to={TASKS_URL}
          search={{ mine: true }}
          icon={ChecklistMinimalistic}
          title="Пункты на мне"
          active={onList && !!current.mine && !savedActive}
          count={counters.checklist}
          countTitle="Задачи, где на вас невыполненный пункт чек-листа"
          onNavigate={onNavigate}
        />
        <MenuLink
          to="/tasks/recurring"
          icon={Repeat}
          title="Регулярные"
          active={location.pathname.startsWith("/tasks/recurring")}
          onNavigate={onNavigate}
        />
        <MenuLink
          to="/tasks/templates"
          icon={NotesMinimalistic}
          title="Шаблоны"
          active={location.pathname.startsWith("/tasks/templates")}
          onNavigate={onNavigate}
        />
      </SidebarNavGroup>
      {counters.leader && (
        <SidebarNavGroup id="tasks-analytics" label="Аналитика">
          <MenuLink
            to="/tasks/team"
            icon={Structure}
            title="Подчинённые"
            active={location.pathname.startsWith("/tasks/team") || (onList && !!current.team)}
            onNavigate={onNavigate}
          />
        </SidebarNavGroup>
      )}
      <SidebarNavGroup id="tasks-projects" label="Проекты">
        {active.map(projectItem)}
        <SidebarMenuItem>
          {/* Кнопка, а не проект: плюс, пунктирная рамка и «Новый проект». */}
          <SidebarNavButton
            active={false}
            className="mt-1 border border-dashed border-white/25 text-white/70"
          >
            <button type="button" onClick={() => setCreating(true)}>
              <SidebarNavContent icon={AddCircle} active={false} title="Новый проект" />
            </button>
          </SidebarNavButton>
        </SidebarMenuItem>
      </SidebarNavGroup>
      {archived.length > 0 && (
        <SidebarNavGroup id="tasks-projects-archive" label="Архив проектов">
          {archived.map(projectItem)}
        </SidebarNavGroup>
      )}
      <NewProjectDialog open={creating} onClose={() => setCreating(false)} />
      {edited && (
        <ProjectSettingsDialog
          key={edited.id}
          project={edited}
          open
          onClose={() => setEditing(null)}
          danger={<ProjectDangerZone project={edited} />}
        />
      )}
      {confirmDialog}
      {saved.length > 0 && (
        <SidebarNavGroup id="tasks-filters" label="Мои фильтры">
          {saved.map((f) => (
            <ContextMenu key={f.id}>
              <ContextMenuTrigger asChild>
                <MenuLink
                  to={TASKS_URL}
                  search={f.params}
                  icon={Filter}
                  title={f.name}
                  active={onList && same(current, f.params)}
                  onNavigate={onNavigate}
                />
              </ContextMenuTrigger>
              <ContextMenuContent className="w-48">
                <ContextMenuItem
                  className="text-destructive"
                  onSelect={() =>
                    void taskAction(qc, "task_filter_delete", { p_id: f.id }).catch((e) =>
                      toast.error(taskErrorText(e)),
                    )
                  }
                >
                  Удалить фильтр
                </ContextMenuItem>
              </ContextMenuContent>
            </ContextMenu>
          ))}
        </SidebarNavGroup>
      )}
    </SidebarContent>
  );
}
