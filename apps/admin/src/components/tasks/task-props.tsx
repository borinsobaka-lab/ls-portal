/**
 * Свойства задачи строками в две колонки — одни у «Новой задачи», регулярной и
 * шаблона: постановщик, исполнитель, руководитель задачи, соисполнители,
 * наблюдатели, срок, проект, теги (и повтор).
 *
 * `visible` — задача ставится по шаблону (решение владельца 2026-12-24): видны
 * только заполненные и обязательные поля, остальные — за «Показать больше».
 */
import { useState, type ReactNode } from "react";
import {
  CalendarClock,
  ChevronDown,
  ChevronUp,
  Eye,
  FolderOpen,
  Repeat,
  Tag,
  UserCog,
  UserPen,
  UserRound,
  Users,
} from "lucide-react";

import {
  PeopleField,
  PersonLine,
  ProjectTag,
  PropRow,
  SeveralModeHint,
} from "@/components/tasks/task-bits";
import { TaskTagsField } from "@/components/tasks/task-tags";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useMyProjects } from "@/lib/tasks/data";
import type { ProjectBrief, TemplateField } from "@/lib/tasks/types";

export const NO_PROJECT = "none";

const HEAD_TIP =
  "Отвечает за задачу вместе с вами: получает все уведомления о ней, принимает работу, меняет срок и людей.";

/** Состояние полей первого блока; у формы и у черновика — одно и то же. */
export type TaskPropsState = {
  assignees: string[];
  setAssignees: (ids: string[]) => void;
  head: string | null;
  setHead: (id: string | null) => void;
  coassignees: string[];
  setCoassignees: (ids: string[]) => void;
  watchers: string[];
  setWatchers: (ids: string[]) => void;
  /** id проекта или NO_PROJECT. */
  project: string;
  setProject: (id: string) => void;
  tags: string[];
  setTags: (ids: string[]) => void;
};

type Row = { key: TemplateField | "creator" | "repeat"; label: string; node: ReactNode };

export function TaskProps({
  state,
  me,
  deadline,
  repeat,
  lockedProject = false,
  extraProject,
  nobody = "не выбран — вам",
  required = [],
  missing = [],
  visible = null,
  only,
}: {
  state: TaskPropsState;
  me: string;
  /** Поле срока; нет — строки «Срок» нет (регулярная: он у расписания). */
  deadline?: ReactNode;
  repeat?: ReactNode;
  /** Проект задан местом (шаблон проекта) — не выбирается. */
  lockedProject?: boolean;
  /** Проект шаблона, где меня нет: ставить в него шаблон разрешает. */
  extraProject?: ProjectBrief | null;
  /** Подпись пустого исполнителя. */
  nobody?: string;
  required?: readonly TemplateField[];
  missing?: readonly TemplateField[];
  /** Что видно сразу; null — всё. */
  visible?: ReadonlySet<TemplateField> | null;
  /** Одна строка — шаг «Упрощённого вида» (template-guide.tsx). */
  only?: TemplateField;
}) {
  const projects = useMyProjects();
  const [more, setMore] = useState(false);
  const {
    assignees,
    setAssignees,
    head,
    setHead,
    coassignees,
    setCoassignees,
    watchers,
    setWatchers,
    project,
    setProject,
    tags,
    setTags,
  } = state;
  const lead = head ? [head] : [];
  const options: ProjectBrief[] =
    extraProject && !projects.some((p) => p.id === extraProject.id)
      ? [...projects, extraProject]
      : projects;
  const flags = (key: TemplateField) => ({
    required: required.includes(key),
    missing: missing.includes(key),
  });

  const people: Row[] = [
    {
      key: "creator",
      label: "Постановщик",
      node: (
        <PropRow icon={UserPen} label="Постановщик">
          <PersonLine id={me} />
        </PropRow>
      ),
    },
    {
      key: "assignee",
      label: "Исполнитель",
      node: (
        <PropRow icon={UserRound} label="Исполнитель" {...flags("assignee")}>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <PeopleField
              reach="task"
              title="Исполнители"
              value={assignees}
              onChange={(ids) => {
                setAssignees(ids);
                // Человек в задаче — в одной роли.
                if (ids.length === 1 && head === ids[0]) setHead(null);
              }}
              addLabel="Выбрать"
            />
            {assignees.length === 0 && !required.includes("assignee") && (
              <span className="text-xs text-muted-foreground">{nobody}</span>
            )}
          </div>
        </PropRow>
      ),
    },
    {
      key: "head",
      label: "Руководитель задачи",
      node: (
        <PropRow icon={UserCog} label="Руководитель задачи" {...flags("head")}>
          <span title={HEAD_TIP} className="min-w-0">
            <PeopleField
              single
              reach="task"
              title="Руководитель задачи"
              value={lead}
              onChange={(ids) => {
                setHead(ids[0] ?? null);
                setCoassignees(coassignees.filter((x) => x !== ids[0]));
                setWatchers(watchers.filter((x) => x !== ids[0]));
              }}
              exclude={assignees.length === 1 ? assignees : []}
              addLabel="Выбрать"
            />
          </span>
        </PropRow>
      ),
    },
    {
      key: "coassignees",
      label: "Соисполнители",
      node: (
        <PropRow icon={Users} label="Соисполнители" {...flags("coassignees")}>
          <PeopleField
            reach="task"
            title="Соисполнители"
            value={coassignees}
            onChange={setCoassignees}
            exclude={[...assignees, ...lead]}
          />
        </PropRow>
      ),
    },
    {
      key: "watchers",
      label: "Наблюдатели",
      node: (
        <PropRow icon={Eye} label="Наблюдатели" {...flags("watchers")}>
          <PeopleField
            reach="watch"
            title="Наблюдатели"
            value={watchers}
            onChange={setWatchers}
            exclude={[...assignees, ...lead, ...coassignees]}
          />
        </PropRow>
      ),
    },
  ];
  const other: Row[] = [];
  if (deadline)
    other.push({
      key: "deadline",
      label: "Срок",
      node: (
        <PropRow icon={CalendarClock} label="Срок" {...flags("deadline")}>
          {deadline}
        </PropRow>
      ),
    });
  if (!lockedProject && (options.length > 0 || required.includes("project")))
    other.push({
      key: "project",
      label: "Проект",
      node: (
        <PropRow icon={FolderOpen} label="Проект" {...flags("project")}>
          <Select value={project} onValueChange={setProject}>
            <SelectTrigger
              aria-label="Проект"
              title="Задачу проекта видят все его участники; «Требует проверки» и правило срока — как в проекте."
              fieldSize="sm"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_PROJECT}>Без проекта</SelectItem>
              {options.map((pr) => (
                <SelectItem key={pr.id} value={pr.id}>
                  <ProjectTag project={pr} />
                </SelectItem>
              ))}
              {project !== NO_PROJECT && !options.some((pr) => pr.id === project) && (
                <SelectItem value={project}>Проект недоступен</SelectItem>
              )}
            </SelectContent>
          </Select>
        </PropRow>
      ),
    });
  other.push({
    key: "tags",
    label: "Теги",
    node: (
      <PropRow icon={Tag} label="Теги" {...flags("tags")}>
        <TaskTagsField value={tags} onChange={setTags} />
      </PropRow>
    ),
  });
  if (repeat)
    other.push({
      key: "repeat",
      label: "Повтор",
      node: (
        <PropRow icon={Repeat} label="Повтор">
          {repeat}
        </PropRow>
      ),
    });

  const all = [...people, ...other];
  if (only) return all.find((r) => r.key === only)?.node ?? null;
  const isShown = (r: Row) => !visible || visible.has(r.key as TemplateField);
  const hidden = all.filter((r) => !isShown(r));
  let left = people;
  let right = other;
  if (visible && !more) {
    const rows = all.filter(isShown);
    left = rows.slice(0, Math.ceil(rows.length / 2));
    right = rows.slice(left.length);
  }
  const column = (rows: Row[]) => (
    <div className="min-w-0">
      {rows.map((r) => (
        <div key={r.key}>{r.node}</div>
      ))}
    </div>
  );
  return (
    <>
      {left.length > 0 && (
        <div className="grid gap-x-8 sm:grid-cols-2">
          {column(left)}
          {column(right)}
        </div>
      )}
      {hidden.length > 0 && (
        <Button
          variant="ghost"
          size="sm"
          className="h-auto min-h-8 max-w-full justify-start whitespace-normal text-left"
          aria-expanded={more}
          onClick={() => setMore((v) => !v)}
        >
          {more ? <ChevronUp /> : <ChevronDown />}
          {more ? (
            "Скрыть лишнее"
          ) : (
            <span>
              Показать больше
              <span className="font-normal text-muted-foreground">
                {" · "}
                {hidden.map((r) => r.label.toLowerCase()).join(", ")}
              </span>
            </span>
          )}
        </Button>
      )}
    </>
  );
}

/** Несколько исполнителей: отдельная каждому или одна общая. */
export function SeveralMode({
  count,
  mode,
  onChange,
}: {
  count: number;
  mode: "shared" | "separate";
  onChange: (m: "shared" | "separate") => void;
}) {
  if (count < 2) return null;
  return (
    <>
      <SegmentedControl
        aria-label="Как поставить нескольким"
        fullWidth
        value={mode}
        onChange={onChange}
        options={[
          { value: "separate", label: `Отдельная каждому (${count})` },
          { value: "shared", label: "Одна общая задача" },
        ]}
      />
      <SeveralModeHint mode={mode} count={count} />
    </>
  );
}
