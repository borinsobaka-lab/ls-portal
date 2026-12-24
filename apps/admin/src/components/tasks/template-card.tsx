/**
 * Шаблон задачи в разделе «Шаблоны» — карточкой или строкой списка: название,
 * кому доступен, описание, что уже заполнено и что обязательно; «Поставить
 * задачу», правка и удаление — тому, кто шаблон ведёт.
 */
import { ClipboardList, Pencil, Trash2 } from "lucide-react";

import { ProjectTag } from "@/components/tasks/task-bits";
import { TaskTagsLine } from "@/components/tasks/task-tags";
import { Button } from "@/components/ui/button";
import { MarkdownDescription } from "@/components/markdown-description";
import { usePeople } from "@/lib/chats/people";
import { plural } from "@/lib/tasks/logic";
import { fieldLabel, templateProject, whoText } from "@/lib/tasks/templates";
import type { TaskTag, TaskTemplate } from "@/lib/tasks/types";
import { cn } from "@/lib/utils";

export type TemplateCardProps = {
  t: TaskTemplate;
  /** «Для всех», «Отдел продаж, Роль: Партнёр». */
  audience: string;
  tags: TaskTag[];
  onUse: () => void;
  onEdit: () => void;
  onDelete: () => void;
};

function Actions({
  t,
  onUse,
  onEdit,
  onDelete,
  className,
}: TemplateCardProps & { className?: string }) {
  return (
    <div className={cn("flex items-center gap-1", className)}>
      {t.available ? (
        <Button variant="outline" size="sm" onClick={onUse}>
          <ClipboardList className="size-4" /> Поставить задачу
        </Button>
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

function Contents({ t }: { t: TaskTemplate }) {
  const { name } = usePeople();
  const items = (t.task.checklists ?? []).reduce((n, c) => n + c.items.length, 0);
  const files = t.task.files?.length ?? 0;
  const extra = [
    items ? `чек-лист — ${items} ${plural(items, "пункт", "пункта", "пунктов")}` : "",
    files ? `${files} ${plural(files, "файл", "файла", "файлов")}` : "",
  ].filter(Boolean);
  return (
    <div className="space-y-1 text-sm text-muted-foreground">
      <p>{[whoText(t.task, name, "Исполнитель не выбран"), ...extra].join(" · ")}</p>
      {t.required.length > 0 && (
        <p>
          <span className="text-destructive">*</span> Обязательно:{" "}
          {t.required.map((k) => fieldLabel(k).toLowerCase()).join(", ")}
        </p>
      )}
    </div>
  );
}

const About = ({ text, className }: { text: string; className?: string }) => (
  <MarkdownDescription text={text} className={cn("line-clamp-3", className)} />
);

export function TemplateCard(props: TemplateCardProps) {
  const { t, audience, tags } = props;
  const project = templateProject(t);
  return (
    <article className="flex min-w-0 flex-col gap-3 rounded-lg border bg-background p-4">
      <TaskTagsLine tags={tags} />
      <div className="min-w-0 space-y-1">
        <h3 className="font-semibold break-words">{t.name}</h3>
        {t.task.title !== t.name && <p className="text-sm break-words">{t.task.title}</p>}
        <p className="line-clamp-2 text-xs text-muted-foreground" title={audience}>
          {audience}
        </p>
      </div>
      {t.description && <About text={t.description} />}
      <Contents t={t} />
      {project && <ProjectTag project={project} className="text-sm text-muted-foreground" />}
      <Actions {...props} className="mt-auto border-t pt-3" />
    </article>
  );
}

export function TemplateRow(props: TemplateCardProps) {
  const { t, audience, tags } = props;
  const project = templateProject(t);
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
      <div className="min-w-0 flex-1 basis-72 space-y-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-medium">{t.name}</span>
          <TaskTagsLine tags={tags} />
          <span className="text-xs text-muted-foreground">{audience}</span>
          {project && <ProjectTag project={project} className="text-xs text-muted-foreground" />}
        </div>
        {t.description && <About text={t.description} className="line-clamp-1" />}
        <Contents t={t} />
      </div>
      <Actions {...props} className="max-sm:w-full" />
    </div>
  );
}
