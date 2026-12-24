/**
 * Теги задач (TASKS_CHATS_PLAN.md, этап 2, бриф 1.12): общие для портала —
 * по городу, каналу, теме. С 2026-12-18 (решение владельца) — как метки в его
 * таск-трекере: цветные плашки над названием задачи, выбор — список с
 * галочками, карандаш «Изменить» (название и цвет), «Создать новый тег».
 * Схема — db/migrations/2026-11-08_zzzzzzzzz_task_tags.sql, цвета —
 * lib/tasks/tags.ts.
 */
import { useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronLeft, Loader2, Pencil, Plus } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { normalizeTagName } from "@/lib/kb/tags";
import { createTag, deleteTag, tagsQuery, taskErrorText, updateTag } from "@/lib/tasks/data";
import { nextTagColor, taskTagColor, TASK_TAG_COLORS } from "@/lib/tasks/tags";
import type { TaskTag, TaskTagInfo } from "@/lib/tasks/types";
import { cn } from "@/lib/utils";

const TASK_TAGS_MAX = 10;

/** Плашка тега. compact — узкая, на карточке доски и в списке задач. */
export function TaskTagChip({
  tag,
  compact = false,
  className,
}: {
  tag: Pick<TaskTag, "name" | "color">;
  compact?: boolean;
  className?: string;
}) {
  const c = taskTagColor(tag.color);
  return (
    <span
      className={cn(
        "inline-flex max-w-full min-w-0 items-center truncate font-semibold",
        compact
          ? "h-4 rounded-sm px-1.5 text-xs leading-4"
          : "h-8 rounded-md px-3 text-sm leading-8",
        className,
      )}
      style={{ background: c.bg, color: c.fg }}
      title={tag.name}
    >
      <span className="truncate">{tag.name}</span>
    </span>
  );
}

/** Теги задачи над названием (доска, список). Нет тегов — ничего. */
export function TaskTagsLine({
  tags,
  className,
}: {
  tags: TaskTag[] | null | undefined;
  className?: string;
}) {
  if (!tags?.length) return null;
  return (
    <div className={cn("flex flex-wrap gap-1", className)}>
      {tags.map((g) => (
        <TaskTagChip key={g.id} tag={g} compact />
      ))}
    </div>
  );
}

/** Теги в окне задачи и при постановке: плашки и «+» — выбор тегов. */
export function TaskTagsField({
  value,
  onChange,
  disabled = false,
}: {
  value: string[];
  onChange: (ids: string[]) => void;
  disabled?: boolean;
}) {
  const { data: tags = [] } = useQuery(tagsQuery);
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  const byId = useMemo(() => new Map(tags.map((t) => [t.id, t])), [tags]);
  const selected = value.map((id) => byId.get(id)).filter((t): t is TaskTagInfo => !!t);

  if (disabled) {
    return selected.length ? (
      <div className="flex flex-wrap gap-1.5">
        {selected.map((t) => (
          <TaskTagChip key={t.id} tag={t} />
        ))}
      </div>
    ) : (
      <span className="text-sm text-muted-foreground">—</span>
    );
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <div ref={anchor} className="flex flex-wrap items-center gap-1.5">
          {selected.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setOpen(true)}
              className="max-w-full rounded-md hover:brightness-95"
            >
              <TaskTagChip tag={t} />
            </button>
          ))}
          <Button
            variant="outline"
            size="sm"
            title="Теги"
            aria-label="Выбрать теги"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            <Plus />
            Добавить
          </Button>
        </div>
      </PopoverAnchor>
      <PopoverContent
        align="start"
        className="w-80 p-3"
        // Клик по плашкам и «+» не закрывает список — их кнопки решают сами.
        onInteractOutside={(e) => {
          if (anchor.current?.contains(e.target as Node)) e.preventDefault();
        }}
      >
        <TagPicker tags={tags} value={value} onChange={onChange} />
      </PopoverContent>
    </Popover>
  );
}

type Editing = { id: string | null; name: string; color: string };

export function TagPicker({
  tags,
  value,
  onChange,
}: {
  tags: TaskTagInfo[];
  value: string[];
  onChange: (ids: string[]) => void;
}) {
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<Editing | null>(null);
  const full = value.length >= TASK_TAGS_MAX;
  const lower = normalizeTagName(search).toLowerCase();
  const shown = lower ? tags.filter((t) => t.name.toLowerCase().includes(lower)) : tags;

  const toggle = (id: string) => {
    if (value.includes(id)) onChange(value.filter((x) => x !== id));
    else if (!full) onChange([...value, id]);
  };

  if (editing) {
    return (
      <TagEditor
        tag={editing}
        info={editing.id ? tags.find((t) => t.id === editing.id) : undefined}
        onBack={() => setEditing(null)}
        onCreated={(id) => {
          if (!value.includes(id) && !full) onChange([...value, id]);
          setSearch("");
          setEditing(null);
        }}
        onDeleted={(id) => {
          if (value.includes(id)) onChange(value.filter((x) => x !== id));
          setEditing(null);
        }}
        onSaved={() => setEditing(null)}
      />
    );
  }

  return (
    <div className="flex flex-col gap-2.5">
      <div className="text-center text-sm font-semibold">Теги</div>
      {tags.length > 6 && (
        <Input
          value={search}
          maxLength={40}
          placeholder="Поиск тегов…"
          fieldSize="sm"
          onChange={(e) => setSearch(e.target.value)}
        />
      )}
      <div className="flex max-h-72 flex-col gap-1 overflow-y-auto">
        {shown.map((t) => {
          const on = value.includes(t.id);
          const c = taskTagColor(t.color);
          const blocked = !on && full;
          return (
            <div key={t.id} className="flex items-center gap-1.5">
              <button
                type="button"
                role="checkbox"
                aria-checked={on}
                aria-label={t.name}
                disabled={blocked}
                onClick={() => toggle(t.id)}
                className={cn(
                  "inline-flex size-[18px] shrink-0 items-center justify-center rounded-[4px] border-2 disabled:opacity-40",
                  on
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-muted-foreground/40",
                )}
              >
                {on && <Check className="size-3" strokeWidth={3} />}
              </button>
              <button
                type="button"
                disabled={blocked}
                onClick={() => toggle(t.id)}
                className="h-8 min-w-0 flex-1 truncate rounded-md px-3 text-left text-sm font-semibold hover:brightness-95 disabled:opacity-40"
                style={{ background: c.bg, color: c.fg }}
                title={t.name}
              >
                {t.name}
              </button>
              {t.can_edit ? (
                <button
                  type="button"
                  title="Изменить тег"
                  aria-label={`Изменить тег «${t.name}»`}
                  onClick={() => setEditing({ id: t.id, name: t.name, color: c.key })}
                  className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted"
                >
                  <Pencil className="size-3.5" />
                </button>
              ) : (
                <span className="size-8 shrink-0" />
              )}
            </div>
          );
        })}
        {shown.length === 0 && (
          <p className="px-1 py-2 text-xs text-muted-foreground">
            {tags.length === 0 ? "Тегов пока нет — создайте первый." : "Ничего не нашлось."}
          </p>
        )}
      </div>
      {full && (
        <p className="text-xs text-muted-foreground">
          У задачи уже {TASK_TAGS_MAX} тегов — больше нельзя.
        </p>
      )}
      <Button
        variant="secondary"
        onClick={() =>
          setEditing({ id: null, name: normalizeTagName(search), color: nextTagColor(tags.length) })
        }
      >
        Создать новый тег
      </Button>
    </div>
  );
}

function TagEditor({
  tag,
  info,
  onBack,
  onCreated,
  onSaved,
  onDeleted,
}: {
  tag: Editing;
  info: TaskTagInfo | undefined;
  onBack: () => void;
  onCreated: (id: string) => void;
  onSaved: () => void;
  onDeleted: (id: string) => void;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState(tag.name);
  const [color, setColor] = useState(tag.color);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const isNew = tag.id === null;
  const clean = normalizeTagName(name);
  const c = taskTagColor(color);

  const save = async () => {
    if (busy) return;
    if (!clean) return void toast.info("Напишите название тега");
    setBusy(true);
    try {
      if (tag.id === null) onCreated(await createTag(qc, clean, color));
      else {
        await updateTag(qc, tag.id, clean, color);
        onSaved();
      }
    } catch (e) {
      toast.error(taskErrorText(e));
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (tag.id === null || busy) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setBusy(true);
    try {
      await deleteTag(qc, tag.id);
      onDeleted(tag.id);
    } catch (e) {
      toast.error(taskErrorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          aria-label="Назад"
          onClick={onBack}
          className="inline-flex size-7 items-center justify-center rounded-md hover:bg-muted"
        >
          <ChevronLeft className="size-4" />
        </button>
        <span className="text-sm font-semibold">{isNew ? "Создание тега" : "Изменение тега"}</span>
      </div>
      <div className="-mx-3 flex bg-muted/60 px-3 py-3.5">
        <span
          className="h-8 min-w-12 max-w-full truncate rounded-md px-3 text-sm leading-8 font-semibold"
          style={{ background: c.bg, color: c.fg }}
        >
          {clean}
        </span>
      </div>
      <label className="flex flex-col gap-1.5 text-xs font-semibold text-muted-foreground">
        Название
        <Input
          autoFocus
          value={name}
          maxLength={40}
          fieldSize="sm"
          placeholder="Казань, VK, отчёт…"
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void save();
            }
          }}
        />
      </label>
      <div className="flex flex-col gap-1.5 text-xs font-semibold text-muted-foreground">
        Цвет
        <div className="grid grid-cols-5 gap-1.5">
          {TASK_TAG_COLORS.map((x) => (
            <button
              key={x.key}
              type="button"
              title={x.label}
              aria-label={x.label}
              aria-pressed={x.key === color}
              onClick={() => setColor(x.key)}
              className={cn(
                "h-7 rounded-sm",
                x.key === color && "outline-2 outline-offset-2 outline-primary",
              )}
              style={{ background: x.bg }}
            />
          ))}
        </div>
      </div>
      <div className="flex items-center justify-between gap-2">
        <Button size="sm" disabled={busy} onClick={() => void save()}>
          {busy && <Loader2 className="size-4 animate-spin" />}
          {isNew ? "Создать" : "Сохранить"}
        </Button>
        {!isNew && (
          <Button
            size="sm"
            variant="destructive"
            disabled={busy}
            onClick={() => void remove()}
            onBlur={() => setConfirmDelete(false)}
          >
            {confirmDelete
              ? info?.count
                ? `Удалить? Задач с тегом: ${info.count}`
                : "Точно удалить?"
              : "Удалить"}
          </Button>
        )}
      </div>
    </div>
  );
}
