/**
 * Шаблон задачи в разделе «Шаблоны» — карточкой: слева цветная иконка,
 * рядом название, кому доступен и описание; ниже — люди с
 * аватарками, что уже заполнено и что обязательно; «Выбрать шаблон», правка и
 * удаление — тому, кто шаблон ведёт. Главное — тёмным, пояснения — серым
 * (решение владельца 2026-12-24).
 */
import type { ReactNode } from "react";
import { CalendarClock, ListChecks, Paperclip, Pencil, Trash2 } from "lucide-react";

import { StaffAvatar } from "@/components/employee-photo";
import { PersonLine, ProjectTag } from "@/components/tasks/task-bits";
import { TemplateIcon } from "@/components/tasks/template-icon";
import { TaskTagsLine } from "@/components/tasks/task-tags";
import { Button } from "@/components/ui/button";
import { MarkdownDescription } from "@/components/markdown-description";
import { usePeople } from "@/lib/chats/people";
import { plural } from "@/lib/tasks/logic";
import { fieldLabel, offsetText, templatePeople, templateProject } from "@/lib/tasks/templates";
import { templateLook } from "@/lib/tasks/template-look";
import type { TaskTag, TaskTemplate } from "@/lib/tasks/types";

export type TemplateCardProps = {
  t: TaskTemplate;
  /** «Для всех», «Отдел продаж, Роль: Партнёр». */
  audience: string;
  tags: TaskTag[];
  onUse: () => void;
  onEdit: () => void;
  onDelete: () => void;
};

function Actions({ t, onUse, onEdit, onDelete }: TemplateCardProps) {
  return (
    <div className="mt-auto flex items-center gap-1 border-t pt-3">
      {t.available ? (
        <Button onClick={onUse}>Выбрать шаблон</Button>
      ) : (
        <span className="text-xs text-muted-foreground">Вы ведёте его для других</span>
      )}
      {t.can_edit && (
        <span className="ml-auto flex items-center">
          <Button
            variant="ghost"
            size="icon-sm"
            title="Изменить"
            aria-label={`Изменить шаблон «${t.name}»`}
            onClick={onEdit}
          >
            <Pencil className="size-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            title="Удалить"
            aria-label={`Удалить шаблон «${t.name}»`}
            onClick={onDelete}
          >
            <Trash2 className="size-4" />
          </Button>
        </span>
      )}
    </div>
  );
}

const AVATARS = 4;

/** Один человек — аватарка и имя; несколько — аватарки внахлёст и сколько ещё. */
function People({ ids }: { ids: string[] }) {
  const { name, person } = usePeople();
  if (ids.length === 1) return <PersonLine id={ids[0]} size="xs" className="font-medium" />;
  const more = ids.length - AVATARS;
  return (
    <span className="flex min-w-0 items-center gap-2" title={ids.map(name).join(", ")}>
      <span className="flex shrink-0 -space-x-1">
        {ids.slice(0, AVATARS).map((id) => (
          <StaffAvatar
            key={id}
            value={person(id)?.avatar_url ?? null}
            name={name(id)}
            className="size-6 text-xs ring-2 ring-background"
          />
        ))}
      </span>
      <span className="truncate font-medium">
        {more > 0 ? `и ещё ${more}` : ids.map((id) => name(id).split(" ")[0]).join(", ")}
      </span>
    </span>
  );
}

function Fact({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 [&_svg]:size-4 [&_svg]:shrink-0">
      {icon}
      {children}
    </span>
  );
}

function Contents({ t }: { t: TaskTemplate }) {
  const items = (t.task.checklists ?? []).reduce((n, c) => n + c.items.length, 0);
  const files = t.task.files?.length ?? 0;
  const days = t.task.deadline_days;
  const people = templatePeople(t.task).filter((p) => p.key === "assignee" || p.ids.length > 0);
  return (
    <>
      <dl className="space-y-1.5 rounded-lg bg-muted/50 px-3 py-2.5 text-sm">
        {people.map((p) => (
          <div key={p.key} className="flex min-w-0 items-center gap-2">
            <dt className="w-28 shrink-0 text-muted-foreground">{p.label}</dt>
            <dd className="min-w-0 flex-1">
              {p.ids.length > 0 ? (
                <People ids={p.ids} />
              ) : (
                <span className="text-muted-foreground">не выбран</span>
              )}
            </dd>
          </div>
        ))}
      </dl>
      {(days != null || items > 0 || files > 0) && (
        <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
          {days != null && <Fact icon={<CalendarClock />}>Срок {offsetText(days)}</Fact>}
          {items > 0 && (
            <Fact icon={<ListChecks />}>
              {items} {plural(items, "пункт", "пункта", "пунктов")}
            </Fact>
          )}
          {files > 0 && (
            <Fact icon={<Paperclip />}>
              {files} {plural(files, "файл", "файла", "файлов")}
            </Fact>
          )}
        </p>
      )}
      {t.required.length > 0 && (
        <p className="text-sm text-muted-foreground">
          <span className="text-destructive">*</span> Обязательно:{" "}
          {t.required.map((k) => fieldLabel(k).toLowerCase()).join(", ")}
        </p>
      )}
    </>
  );
}

export function TemplateCard(props: TemplateCardProps) {
  const { t, audience, tags } = props;
  const project = templateProject(t);
  return (
    <article className="flex min-w-0 flex-col gap-3 rounded-lg border bg-background p-4">
      <div className="flex min-w-0 gap-3">
        <TemplateIcon look={templateLook(t)} />
        <div className="min-w-0 flex-1 space-y-1">
          <h3 className="font-semibold break-words">{t.name}</h3>
          {t.task.title !== t.name && <p className="text-sm break-words">{t.task.title}</p>}
          {/* У шаблона проекта «кому доступен» и есть проект — одной строкой, с его цветом. */}
          {t.scope !== "project" && (
            <p className="line-clamp-2 text-xs text-muted-foreground" title={audience}>
              {audience}
            </p>
          )}
          {project && <ProjectTag project={project} className="text-sm font-medium" />}
        </div>
      </div>
      <TaskTagsLine tags={tags} />
      {t.description && (
        <MarkdownDescription
          text={t.description}
          className="line-clamp-3 text-sm text-muted-foreground"
        />
      )}
      <Contents t={t} />
      <Actions {...props} />
    </article>
  );
}
