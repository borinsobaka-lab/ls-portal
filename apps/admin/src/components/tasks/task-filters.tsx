/**
 * Фильтры задач — одни и те же в списке, в проекте и на досках: статус, срок,
 * проект, тег, постановщик, исполнитель, соисполнитель, «Только срочные»,
 * «закрыты за период», «Завершённые»,
 * порядок и группировка. Каждая страница показывает свои (`show`) и кладёт их
 * в свою плашку TableToolbar — поэтому это список элементов, а не компонент
 * (плашка разбирает детей по одному).
 */
import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowDown, X } from "lucide-react";

import { PersonFilter } from "@/components/tasks/person-filter";
import { ProjectTag } from "@/components/tasks/task-bits";
import { TaskTagChip } from "@/components/tasks/task-tags";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { tagsQuery, useMyProjects } from "@/lib/tasks/data";
import { STATUS_LABEL } from "@/lib/tasks/logic";
import { DEADLINE_FILTERS, GROUP_OPTIONS, SORT_OPTIONS, STATUS_ORDER } from "@/lib/tasks/search";
import type { TaskFilters, TaskGroupBy, TaskSort, TaskStatus } from "@/lib/tasks/types";

const ALL = "all";
const NONE = "none";

export type TaskFilterKey =
  | "status"
  | "deadline"
  | "project"
  | "tag"
  | "sort"
  | "creator"
  | "assignee"
  | "group"
  | "done"
  | "urgent"
  | "coassignee";

/** Справочники фильтров: мои проекты и теги портала. */
export function useTaskFilterRefs() {
  const projects = useMyProjects();
  const { data: tags = [] } = useQuery(tagsQuery);
  return { projects, tags };
}

export function taskFilterItems({
  filters,
  set,
  show,
  refs,
  id,
  groups = GROUP_OPTIONS.map((g) => g.key),
  groupLabel = "Без группировки",
  board = false,
}: {
  filters: TaskFilters;
  set: (patch: Partial<TaskFilters>) => void;
  show: TaskFilterKey[];
  refs: ReturnType<typeof useTaskFilterRefs>;
  /** Приставка id полей — на странице может быть одна плашка. */
  id: string;
  /** Какие группировки предложить (доске — дорожки). */
  groups?: TaskGroupBy[];
  groupLabel?: string;
  /**
   * Доска: вместо «Группы: …» — «Вид: Общая доска / По исполнителям»
   * (решение владельца 2026-12-18: «Группы: Без дорожек» было непонятно).
   */
  board?: boolean;
}): ReactNode[] {
  const has = (k: TaskFilterKey) => show.includes(k);
  const items: ReactNode[] = [];
  if (has("status"))
    items.push(
      <Select
        key="status"
        value={filters.status?.[0] ?? ALL}
        onValueChange={(v) => set({ status: v === ALL ? undefined : [v as TaskStatus] })}
      >
        <SelectTrigger className="w-44" aria-label="Статус">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL}>Все статусы</SelectItem>
          {STATUS_ORDER.map((s) => (
            <SelectItem key={s} value={s}>
              {STATUS_LABEL[s]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>,
    );
  if (has("deadline")) {
    items.push(
      <Select
        key="deadline"
        value={filters.deadline ?? ALL}
        onValueChange={(v) =>
          set({ deadline: v === ALL ? undefined : (v as TaskFilters["deadline"]) })
        }
      >
        <SelectTrigger className="w-40" aria-label="Срок">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL}>Любой срок</SelectItem>
          {DEADLINE_FILTERS.map((d) => (
            <SelectItem key={d.key} value={d.key}>
              {d.title}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>,
    );
    if (filters.deadline === "range")
      items.push(
        <div key="deadline-range" className="flex items-center gap-1.5">
          <Input
            type="date"
            className="w-40"
            aria-label="Срок с"
            value={filters.dfrom ?? ""}
            onChange={(e) => set({ dfrom: e.target.value || undefined })}
          />
          <span className="text-muted-foreground">—</span>
          <Input
            type="date"
            className="w-40"
            aria-label="Срок по"
            value={filters.dto ?? ""}
            onChange={(e) => set({ dto: e.target.value || undefined })}
          />
        </div>,
      );
  }
  if (has("project") && refs.projects.length > 0)
    items.push(
      <Select
        key="project"
        value={filters.project ?? ALL}
        onValueChange={(v) => set({ project: v === ALL ? undefined : v })}
      >
        <SelectTrigger className="w-44" aria-label="Проект">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL}>Все проекты</SelectItem>
          {refs.projects.map((p) => (
            <SelectItem key={p.id} value={p.id}>
              <ProjectTag project={p} />
            </SelectItem>
          ))}
        </SelectContent>
      </Select>,
    );
  if (has("tag") && refs.tags.length > 0)
    items.push(
      <Select
        key="tag"
        value={filters.tag ?? ALL}
        onValueChange={(v) => set({ tag: v === ALL ? undefined : v })}
      >
        <SelectTrigger className="w-40" aria-label="Тег">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL}>Все теги</SelectItem>
          {refs.tags.map((g) => (
            <SelectItem key={g.id} value={g.id}>
              <TaskTagChip tag={g} />
            </SelectItem>
          ))}
        </SelectContent>
      </Select>,
    );
  if (has("sort"))
    items.push(
      <Select
        key="sort"
        value={filters.sort ?? "deadline"}
        onValueChange={(v) =>
          set({ sort: v === "deadline" ? undefined : (v as TaskSort), dir: undefined })
        }
      >
        <SelectTrigger className="w-60" aria-label="Порядок">
          {/* Подпись в поле: рядом стояли два одинаковых «По сроку». */}
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="mr-1.5 shrink-0 text-muted-foreground">Порядок:</span>
            <span className="truncate">
              <SelectValue />
            </span>
            {filters.dir === "desc" && (
              <ArrowDown aria-label="по убыванию" className="size-3.5 shrink-0" />
            )}
          </span>
        </SelectTrigger>
        <SelectContent>
          {SORT_OPTIONS.map((o) => (
            <SelectItem key={o.key} value={o.key}>
              {o.title}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>,
    );
  if (has("group"))
    items.push(
      <Select
        key="group"
        value={filters.group ?? NONE}
        onValueChange={(v) => set({ group: v === NONE ? undefined : (v as TaskGroupBy) })}
      >
        <SelectTrigger className="w-60" aria-label="Группировка">
          {/* Подпись в поле: рядом стояли два одинаковых «По сроку». */}
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="mr-1.5 shrink-0 text-muted-foreground">
              {board ? "Вид:" : "Группы:"}
            </span>
            <span className="truncate">
              <SelectValue />
            </span>
          </span>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={NONE}>{board ? "Общая доска" : groupLabel}</SelectItem>
          {GROUP_OPTIONS.filter((g) => groups.includes(g.key)).map((g) => (
            <SelectItem key={g.key} value={g.key}>
              {board && g.key === "assignee" ? "По исполнителям" : g.title}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>,
    );
  if (has("creator"))
    items.push(
      <PersonFilter
        key="creator"
        label="Постановщик"
        value={filters.creator}
        onChange={(v) => set({ creator: v })}
      />,
    );
  if (has("assignee"))
    items.push(
      <PersonFilter
        key="assignee"
        label="Исполнитель"
        value={filters.assignee}
        onChange={(v) => set({ assignee: v })}
      />,
    );
  if (has("coassignee"))
    items.push(
      <PersonFilter
        key="coassignee"
        label="Соисполнитель"
        value={filters.coassignee}
        onChange={(v) => set({ coassignee: v })}
      />,
    );
  if (has("urgent"))
    items.push(
      <div key="urgent" className="flex h-10 items-center gap-2 px-1">
        <Switch
          id={`${id}-urgent`}
          checked={!!filters.urgent}
          onCheckedChange={(v) => set({ urgent: v || undefined })}
        />
        <Label htmlFor={`${id}-urgent`} className="cursor-pointer whitespace-nowrap">
          Только срочные
        </Label>
      </div>,
    );
  if (filters.zfrom || filters.zto)
    items.push(
      <span
        key="closed"
        className="inline-flex h-10 items-center gap-1 rounded-md border border-input bg-field pr-1 pl-3 text-sm"
      >
        <span className="text-muted-foreground">Закрыты:</span>
        <span className="whitespace-nowrap">
          {[filters.zfrom, filters.zto]
            .map((d) => (d ? d.split("-").reverse().slice(0, 2).join(".") : "…"))
            .join("–")}
        </span>
        <button
          type="button"
          aria-label="Сбросить: закрыты за период"
          className="rounded p-1 hover:bg-muted"
          onClick={() => set({ zfrom: undefined, zto: undefined })}
        >
          <X className="size-3.5" />
        </button>
      </span>,
    );
  if (has("done"))
    items.push(
      <div key="done" className="flex h-10 items-center gap-2 px-1">
        <Switch
          id={`${id}-done`}
          checked={!!filters.done}
          onCheckedChange={(v) => set({ done: v || undefined })}
        />
        <Label htmlFor={`${id}-done`} className="cursor-pointer whitespace-nowrap">
          Завершённые
        </Label>
      </div>,
    );
  return items;
}
