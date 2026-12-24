/**
 * Шаблон задачи в разделе «Шаблоны» — карточкой: название, кому доступен,
 * описание, что уже заполнено и что обязательно; «Выбрать шаблон», правка и
 * удаление — тому, кто шаблон ведёт.
 */
import { Pencil, Trash2 } from "lucide-react";

import { ProjectTag } from "@/components/tasks/task-bits";
import { TaskTagsLine } from "@/components/tasks/task-tags";
import { Button } from "@/components/ui/button";
import { MarkdownDescription } from "@/components/markdown-description";
import { usePeople } from "@/lib/chats/people";
import { plural } from "@/lib/tasks/logic";
import { fieldLabel, templateProject, whoText } from "@/lib/tasks/templates";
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
      {t.description && <MarkdownDescription text={t.description} className="line-clamp-3" />}
      <Contents t={t} />
      {project && <ProjectTag project={project} className="text-sm text-muted-foreground" />}
      <Actions {...props} />
    </article>
  );
}
