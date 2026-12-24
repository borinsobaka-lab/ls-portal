/**
 * Чек-листы задачи (план, 4.6, боль № 9): несколько списков, у пункта —
 * свой исполнитель (не в задаче — станет соисполнителем), кто и когда
 * отметил. Правят постановщик, исполнитель, соисполнители; отмечает и
 * исполнитель пункта.
 */
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ListChecks, Plus, Trash2, UserPlus } from "lucide-react";
import { toast } from "sonner";

import { PeopleDialog } from "@/components/people/people-dialog";
import { useConfirm } from "@/components/confirm-dialog";
import { PersonLine, TASK_SECTION } from "@/components/tasks/task-bits";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { usePeople } from "@/lib/chats/people";
import { formatDateTime } from "@/lib/format";
import { taskAction, taskErrorText, toggleCheckItem } from "@/lib/tasks/data";
import type { Checklist, ChecklistItem, TaskFull } from "@/lib/tasks/types";
import { cn } from "@/lib/utils";

export function TaskChecklists({
  task,
  canWork,
  me,
}: {
  task: TaskFull;
  canWork: boolean;
  me: string;
}) {
  const qc = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState("");
  const call = async (fn: string, args: Record<string, unknown>) => {
    try {
      await taskAction(qc, fn, args);
      return true;
    } catch (e) {
      toast.error(taskErrorText(e));
      return false;
    }
  };
  // Галочка — сразу на экране; сбой — возвращается, ошибка — тем же тостом.
  const toggle = (item: ChecklistItem, done: boolean) =>
    void toggleCheckItem(qc, task, item, done, me).catch((e) => toast.error(taskErrorText(e)));

  if (!task.checklists.length && !canWork) return null;
  return (
    <section className={cn(TASK_SECTION, "space-y-3")}>
      <div className="flex items-center gap-2">
        <h3 className="flex items-center gap-2 font-semibold">
          <ListChecks className="size-4 text-muted-foreground" /> Чек-листы
          {task.check_total > 0 && (
            <span className="text-sm font-normal text-muted-foreground">
              {task.check_done} из {task.check_total}
            </span>
          )}
        </h3>
      </div>
      {task.checklists.map((l) => (
        <ChecklistBlock key={l.id} list={l} canWork={canWork} me={me} call={call} toggle={toggle} />
      ))}
      {canWork && !task.checklists.length && !adding && <FirstItem task={task} />}
      {canWork && task.checklists.length > 0 && !adding && (
        <button
          type="button"
          className="tap-area relative inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
          onClick={() => setAdding(true)}
        >
          <Plus className="size-4" /> Ещё чек-лист
        </button>
      )}
      {adding && (
        <form
          className="flex gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!title.trim()) return void toast.info("Напишите название чек-листа");
            if (
              await call("task_checklist_save", {
                p_task: task.id,
                p_id: null,
                p_title: title.trim(),
              })
            ) {
              setTitle("");
              setAdding(false);
            }
          }}
        >
          <Input
            autoFocus
            value={title}
            placeholder="Название чек-листа"
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && setAdding(false)}
            onBlur={() => !title.trim() && setAdding(false)}
          />
          <Button type="submit">Добавить</Button>
        </form>
      )}
    </section>
  );
}

/**
 * Чек-листов ещё нет: сразу поле «Добавить пункт» — первый пункт заводит
 * чек-лист «Чек-лист» (переименовать — нажатием на название).
 */
/** Чек-лист, заведённый полем «Добавить пункт», — его поле получит курсор. */
let focusListId: string | null = null;

function FirstItem({ task }: { task: TaskFull }) {
  const qc = useQueryClient();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        const value = text.trim();
        if (!value || busy) return;
        setBusy(true);
        try {
          const list = await taskAction(qc, "task_checklist_save", {
            p_task: task.id,
            p_id: null,
            p_title: "Чек-лист",
          });
          focusListId = String(list);
          await taskAction(qc, "task_check_item_save", {
            p_checklist: list,
            p_id: null,
            p_text: value,
            p_assignee: null,
          });
          setText("");
        } catch (err) {
          toast.error(taskErrorText(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <Input
        value={text}
        disabled={busy}
        aria-label="Добавить пункт чек-листа"
        placeholder="Добавить пункт"
        onChange={(e) => setText(e.target.value)}
      />
    </form>
  );
}

const takeFocus = (id: string) => {
  if (focusListId !== id) return false;
  // Снимаем после отрисовки: повторный проход того же рендера тоже получит true.
  window.setTimeout(() => {
    if (focusListId === id) focusListId = null;
  }, 0);
  return true;
};

function ChecklistBlock({
  list,
  canWork,
  me,
  call,
  toggle,
}: {
  list: Checklist;
  canWork: boolean;
  me: string;
  call: (fn: string, args: Record<string, unknown>) => Promise<boolean>;
  toggle: (item: ChecklistItem, done: boolean) => void;
}) {
  const { confirm, confirmDialog } = useConfirm();
  const [text, setText] = useState("");
  const [rename, setRename] = useState<string | null>(null);
  const done = list.items.filter((i) => i.done_at).length;
  return (
    <div className="rounded-lg border bg-background">
      <div className="flex items-center gap-2 border-b px-3 py-2">
        {rename !== null ? (
          <Input
            autoFocus
            fieldSize="sm"
            value={rename}
            onChange={(e) => setRename(e.target.value)}
            onBlur={async () => {
              if (rename.trim() && rename.trim() !== list.title)
                await call("task_checklist_save", {
                  p_task: null,
                  p_id: list.id,
                  p_title: rename.trim(),
                });
              setRename(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              if (e.key === "Escape") setRename(null);
            }}
          />
        ) : (
          <button
            type="button"
            disabled={!canWork}
            className="min-w-0 flex-1 truncate text-left text-sm font-medium"
            onClick={() => setRename(list.title)}
          >
            {list.title}
          </button>
        )}
        <span className="shrink-0 text-xs text-muted-foreground">
          {done} / {list.items.length}
        </span>
        {canWork && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Удалить чек-лист «${list.title}»`}
            onClick={async () => {
              const ok = await confirm({
                title: `Удалить чек-лист «${list.title}»?`,
                description: "Пункты пропадут вместе с ним.",
                confirmLabel: "Удалить",
              });
              if (ok) await call("task_checklist_delete", { p_id: list.id });
            }}
          >
            <Trash2 className="size-4" />
          </Button>
        )}
      </div>
      <ul className="divide-y">
        {list.items.map((i) => (
          <Item
            key={i.id}
            item={i}
            listId={list.id}
            canWork={canWork}
            me={me}
            call={call}
            toggle={toggle}
          />
        ))}
      </ul>
      {canWork && (
        <form
          className="px-3 py-2"
          onSubmit={async (e) => {
            e.preventDefault();
            const value = text.trim();
            if (!value) return;
            // Поле очищается сразу: следующий пункт можно набирать, не дожидаясь ответа.
            setText("");
            if (
              !(await call("task_check_item_save", {
                p_checklist: list.id,
                p_id: null,
                p_text: value,
                p_assignee: null,
              }))
            )
              setText((t) => t || value);
          }}
        >
          <Input
            autoFocus={takeFocus(list.id)}
            value={text}
            aria-label={`Добавить пункт в «${list.title}»`}
            placeholder="Добавить пункт"
            onChange={(e) => setText(e.target.value)}
          />
        </form>
      )}
      {confirmDialog}
    </div>
  );
}

function Item({
  item,
  listId,
  canWork,
  me,
  call,
  toggle,
}: {
  item: ChecklistItem;
  listId: string;
  canWork: boolean;
  me: string;
  call: (fn: string, args: Record<string, unknown>) => Promise<boolean>;
  toggle: (item: ChecklistItem, done: boolean) => void;
}) {
  const { name } = usePeople();
  const [edit, setEdit] = useState<string | null>(null);
  const [pick, setPick] = useState(false);
  const canToggle = canWork || item.assignee_id === me;
  const save = (text: string, assignee: string | null) =>
    call("task_check_item_save", {
      p_checklist: listId,
      p_id: item.id,
      p_text: text,
      p_assignee: assignee,
    });
  return (
    <li className="group flex items-start gap-2 px-3 py-2">
      <Checkbox
        className="mt-0.5"
        checked={!!item.done_at}
        disabled={!canToggle}
        aria-label={item.text}
        onCheckedChange={(v) => toggle(item, v === true)}
      />
      <div className="min-w-0 flex-1">
        {edit !== null ? (
          <Input
            autoFocus
            fieldSize="sm"
            value={edit}
            onChange={(e) => setEdit(e.target.value)}
            onBlur={async () => {
              if (edit.trim() && edit.trim() !== item.text)
                await save(edit.trim(), item.assignee_id);
              setEdit(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              if (e.key === "Escape") setEdit(null);
            }}
          />
        ) : (
          <button
            type="button"
            disabled={!canWork}
            onClick={() => setEdit(item.text)}
            className={cn(
              "block w-full text-left text-sm break-words",
              item.done_at && "text-muted-foreground line-through",
            )}
          >
            {item.text}
          </button>
        )}
        {item.done_at && (
          <span className="text-xs text-muted-foreground">
            {item.done_by ? name(item.done_by) : ""}, {formatDateTime(item.done_at)}
          </span>
        )}
      </div>
      <button
        type="button"
        disabled={!canWork}
        aria-haspopup="dialog"
        onClick={() => setPick(true)}
        className="tap-area relative shrink-0 rounded-full text-sm text-muted-foreground hover:text-foreground disabled:cursor-default"
        aria-label={
          item.assignee_id ? `Исполнитель пункта: ${name(item.assignee_id)}` : "Назначить пункт"
        }
      >
        {item.assignee_id ? (
          // Пункт «на имя» (общая задача на нескольких) — только аватарка.
          item.text === name(item.assignee_id) ? (
            <PersonLine
              id={item.assignee_id}
              size="xs"
              className="max-w-7 [&>span:last-child]:sr-only"
            />
          ) : (
            <PersonLine id={item.assignee_id} size="xs" className="max-w-40" />
          )
        ) : (
          canWork && (
            <UserPlus className="size-4 opacity-0 group-hover:opacity-100 focus:opacity-100" />
          )
        )}
      </button>
      <PeopleDialog
        open={pick}
        onClose={() => setPick(false)}
        single
        reach="task"
        title="Кто делает этот пункт"
        description={
          item.assignee_id ? "Нажмите на выбранного ещё раз — исполнитель снимется." : undefined
        }
        value={item.assignee_id ? [item.assignee_id] : []}
        onSubmit={([uid]) => {
          setPick(false);
          void save(item.text, uid === item.assignee_id ? null : uid);
        }}
      />
      {canWork && (
        <button
          type="button"
          aria-label={`Удалить пункт «${item.text}»`}
          className="shrink-0 rounded p-0.5 text-muted-foreground opacity-0 group-hover:opacity-100 hover:text-destructive focus:opacity-100"
          onClick={() => void call("task_check_item_delete", { p_id: item.id })}
        >
          <Trash2 className="size-4" />
        </button>
      )}
    </li>
  );
}
