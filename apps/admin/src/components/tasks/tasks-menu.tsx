/**
 * Меню раздела «Задачи» в боковой панели: «Список» (счётчик — просроченные
 * и ждущие моей проверки; роли — вкладками над списком), «Мой план»,
 * «Пункты на мне», «Регулярные», «Шаблоны»; блок «Аналитика» — «Подчинённые» (руководителю;
 * решение владельца 2026-12-18); «Проекты» — все видимые проекты и «Новый
 * проект» (страницы «Все проекты» нет, решение владельца 2026-12-18), архив
 * проектов — отдельным блоком; сохранённые фильтры (правой кнопкой — удалить).
 */
import { Link, useRouterState } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ComponentProps } from "react";
import { toast } from "sonner";

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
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
import { NewProjectDialog } from "@/components/tasks/project-form";
import { SidebarContent, SidebarMenuItem } from "@/components/ui/sidebar";
import { TASKS_URL } from "@/lib/nav-sections";
import {
  projectsQuery,
  taskAction,
  taskErrorText,
  taskFiltersQuery,
  useTaskCounters,
} from "@/lib/tasks/data";
import { cleanFilters, projectMenuColor } from "@/lib/tasks/logic";
import type { Project, TaskFilters } from "@/lib/tasks/types";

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
  // Отдельной страницы «Все проекты» нет (решение владельца 2026-12-18):
  // в меню — все видимые проекты (мои и открытые), архивные — блоком ниже.
  const active = projects.filter((p) => !p.archived_at);
  const archived = projects.filter((p) => p.archived_at);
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
    return (
      <SidebarMenuItem key={p.id}>
        {/* Иконка проекта — его цвета, свечение того же цвета. */}
        <SidebarNavButton active={on} className={p.my_role ? undefined : "text-white/60"}>
          <Link
            to="/tasks/projects/$projectId"
            params={{ projectId: p.id }}
            onClick={onNavigate}
            className={SIDEBAR_NAV_LINK_CLASS}
            title={p.my_role ? undefined : "Открытый проект — вы не участник"}
          >
            <SidebarNavContent
              icon={markIcon(p.icon)}
              color={projectMenuColor(p.color)}
              active={on}
              title={p.title}
              badge={p.my_role ? p.overdue_count : undefined}
            />
          </Link>
        </SidebarNavButton>
      </SidebarMenuItem>
    );
  };

  return (
    <SidebarContent aria-label="Задачи" className="sidebar-scroll gap-1">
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
