/**
 * Быстрая правка карточки на досках (решение владельца 2026-12-18, по образцу
 * его таск-трекера): правая кнопка по карточке (на телефоне — подержать и
 * отпустить) затемняет экран, карточка на своём месте становится полем
 * названия с кнопкой «Сохранить» под ней, рядом — столбик действий:
 * «Открыть карточку», «Изменить метки», «Изменить участников», «Изменить
 * даты», «Переместить в этап» (доска), «Копировать карточку», «Удалить».
 * Метки, участники и срок открываются панелью на месте столбика и пишутся
 * сразу, как в окне задачи. Что можно — `taskPerms`, последнее слово — у
 * базы. Пользуется `BoardTaskCard` (`board-kit.tsx`).
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  ArrowRight,
  CalendarClock,
  Copy,
  CreditCard,
  Tag,
  Trash2,
  UserPlus,
} from "lucide-react";
import { toast } from "sonner";

import { useConfirm } from "@/components/confirm-dialog";
import { DeadlinePicker } from "@/components/tasks/deadline-picker";
import { PeopleField } from "@/components/tasks/task-bits";
import { AskTextDialog, type Ask } from "@/components/tasks/task-card-parts";
import { TagPicker, TaskTagsLine } from "@/components/tasks/task-tags";
import { Button } from "@/components/ui/button";
import {
  deleteTask,
  setTaskTags,
  tagsQuery,
  taskAction,
  taskCardQuery,
  taskErrorText,
  updateTask,
  useTaskClock,
  useWorkCalendar,
} from "@/lib/tasks/data";
import type { ColumnAction } from "@/lib/tasks/board";
import { assigneeOf, formatMoment, headOf, memberIds, taskPerms } from "@/lib/tasks/logic";
import type { TaskRow } from "@/lib/tasks/types";
import { openTaskCopy } from "@/lib/tasks/task-window";
import { cn } from "@/lib/utils";

/** Что доска добавляет в меню карточки. */
export type CardMenu = {
  /** Этапы, куда можно перенести (пункт «Переместить в этап»). */
  moveTo?: { label: string; run: () => void }[];
  /** Ещё действия доски: «Принять», «Убрать из плана»… */
  extra?: ColumnAction[];
};

type View = "menu" | "tags" | "people" | "dates" | "move";

const SIDE_W = 272;
const GAP = 8;

export function CardQuickEdit({
  task: row,
  rect,
  menu,
  onOpen,
  onClose,
}: {
  task: TaskRow;
  /** Где карточка на экране — окно встаёт на её место. */
  rect: DOMRect;
  menu?: CardMenu;
  onOpen: (n: number) => void;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  // Полная карточка: правило срока, описание и чек-листы для копии.
  const { data: full } = useQuery({ ...taskCardQuery(row.number), staleTime: 30_000 });
  const t = full ?? row;
  const perms = taskPerms({ ...t, deadline_rule: full?.deadline_rule });
  const { confirm, confirmDialog } = useConfirm();
  const { tz, workdayEnd } = useTaskClock();
  const calendar = useWorkCalendar(tz);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [view, setView] = useState<View>("menu");
  const [title, setTitle] = useState(row.title);
  const [busy, setBusy] = useState(false);
  // Палец, отпущенный после долгого нажатия, не должен нажать пункт под ним.
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    const id = window.setTimeout(() => setArmed(true), 350);
    return () => window.clearTimeout(id);
  }, []);

  const layout = usePlacement(rect);
  const boxRef = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(layout.top);
  // Не помещается снизу — окно поднимается (меряем после раскладки и при смене панели).
  useLayoutEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const fit = () => {
      const h = el.getBoundingClientRect().height;
      setTop(Math.max(GAP, Math.min(layout.top, window.innerHeight - GAP - h)));
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [layout.top, view]);

  const fail = (e: unknown) => {
    toast.error(taskErrorText(e));
  };

  const saveTitle = async () => {
    const v = title.trim();
    if (!v || v === row.title || !perms.edit) {
      onClose();
      return;
    }
    setBusy(true);
    try {
      await updateTask(qc, row, { title: v });
      onClose();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    setBusy(true);
    try {
      const card = full ?? (await qc.fetchQuery(taskCardQuery(row.number)));
      onClose();
      openTaskCopy(card);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    const ok = await confirm({
      title: `Удалить задачу «${row.title}»?`,
      description:
        "Задача удалится у всех участников вместе с комментариями, файлами и историей — вернуть её будет нельзя. Если задача просто больше не нужна, её можно отменить в карточке.",
      confirmLabel: "Удалить",
    });
    if (!ok) return;
    try {
      await deleteTask(qc, row);
      toast.success("Задача удалена");
      onClose();
    } catch (e) {
      fail(e);
    }
  };

  const changeDeadline = (iso: string | null) => {
    if (perms.deadline === "reason") {
      setAsk({
        title: "Перенести срок",
        description: `Новый срок — ${formatMoment(iso, tz)}. Постановщик увидит причину в истории и в уведомлении.`,
        label: "Причина переноса",
        required: true,
        confirm: "Перенести",
        run: async (text) => {
          try {
            await updateTask(qc, row, { deadline: iso }, text);
          } catch (e) {
            fail(e);
            throw e;
          }
        },
      });
      return;
    }
    void updateTask(qc, row, { deadline: iso }).catch(fail);
  };
  const assignee = assigneeOf(t);
  const head = headOf(t);
  const lead = head ? [head] : [];
  const co = memberIds(t, "coassignee");
  const watchers = memberIds(t, "watcher");
  const setMembers = (next: { assignee?: string; co?: string[]; watchers?: string[] }) =>
    void taskAction(qc, "task_set_members", {
      p_task: row.id,
      p_assignee: next.assignee ?? assignee,
      p_coassignees: next.co ?? co,
      p_watchers: next.watchers ?? watchers,
    }).catch(fail);

  const { data: allTags = [] } = useQuery(tagsQuery);
  const [tagIds, setTagIds] = useState(() => t.tags.map((g) => g.id));
  const changeTags = (ids: string[]) => {
    const prev = tagIds;
    setTagIds(ids);
    void setTaskTags(qc, row, ids).catch((e) => {
      setTagIds(prev);
      fail(e);
    });
  };

  const run = (fn: () => void) => () => {
    onClose();
    fn();
  };

  const side =
    view === "menu" ? (
      <div className="flex flex-col items-start gap-1.5">
        <Pill icon={CreditCard} onClick={run(() => onOpen(row.number))}>
          Открыть карточку
        </Pill>
        {perms.worker && (
          <Pill icon={Tag} onClick={() => setView("tags")}>
            Изменить метки
          </Pill>
        )}
        {perms.boss && (
          <Pill icon={UserPlus} onClick={() => setView("people")}>
            Изменить участников
          </Pill>
        )}
        {perms.deadline && (
          <Pill icon={CalendarClock} onClick={() => setView("dates")}>
            Изменить даты
          </Pill>
        )}
        {!!menu?.moveTo?.length && (
          <Pill icon={ArrowRight} onClick={() => setView("move")}>
            Переместить в этап
          </Pill>
        )}
        {menu?.extra?.map((a) => (
          <Pill key={a.label} icon={a.icon} danger={a.danger} onClick={run(a.run)}>
            {a.label}
          </Pill>
        ))}
        <Pill icon={Copy} disabled={busy} onClick={() => void copy()}>
          Копировать задачу
        </Pill>
        {perms.boss && (
          <Pill icon={Trash2} danger onClick={() => void remove()}>
            Удалить
          </Pill>
        )}
      </div>
    ) : (
      <Panel
        title={
          // У выбора тегов свой заголовок.
          view === "tags"
            ? null
            : view === "people"
              ? "Участники"
              : view === "dates"
                ? "Срок"
                : "Переместить в этап"
        }
        onBack={() => setView("menu")}
      >
        {view === "tags" && <TagPicker tags={allTags} value={tagIds} onChange={changeTags} />}
        {view === "people" && (
          <div className="space-y-3">
            <PanelRow label="Исполнитель">
              <PeopleField
                single
                reach="task"
                title="Исполнитель"
                value={assignee ? [assignee] : []}
                onChange={(ids) => ids[0] && setMembers({ assignee: ids[0] })}
              />
            </PanelRow>
            <PanelRow label="Руководитель задачи">
              <PeopleField
                single
                reach="task"
                title="Руководитель задачи"
                value={lead}
                onChange={(ids) =>
                  void taskAction(qc, "task_set_head", {
                    p_task: row.id,
                    p_user: ids[0] ?? null,
                  }).catch(fail)
                }
                exclude={assignee ? [assignee] : []}
              />
            </PanelRow>
            <PanelRow label="Соисполнители">
              <PeopleField
                reach="task"
                title="Соисполнители"
                value={co}
                onChange={(ids) => setMembers({ co: ids })}
                exclude={[...(assignee ? [assignee] : []), ...lead]}
              />
            </PanelRow>
            <PanelRow label="Наблюдатели">
              <PeopleField
                reach="watch"
                title="Наблюдатели"
                value={watchers}
                onChange={(ids) => setMembers({ watchers: ids })}
                exclude={[...(assignee ? [assignee] : []), ...lead, ...co]}
              />
            </PanelRow>
          </div>
        )}
        {view === "dates" && (
          <div className="space-y-2">
            <DeadlinePicker
              value={t.deadline}
              onChange={changeDeadline}
              tz={tz}
              workdayEnd={workdayEnd}
              calendar={calendar}
              allowClear={perms.boss}
            />
            {perms.deadline === "reason" && (
              <p className="text-xs text-muted-foreground">
                Перенос срока — с причиной: постановщик увидит её в истории.
              </p>
            )}
          </div>
        )}
        {view === "move" && (
          <div className="flex flex-col">
            {menu?.moveTo?.map((m) => (
              <button
                key={m.label}
                type="button"
                onClick={run(m.run)}
                className="rounded-md px-2.5 py-2 text-left text-sm hover:bg-muted"
              >
                {m.label}
              </button>
            ))}
          </div>
        )}
      </Panel>
    );

  return (
    <DialogPrimitive.Root open onOpenChange={(o) => !o && onClose()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/55 data-[state=open]:animate-in data-[state=open]:fade-in-0" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          onOpenAutoFocus={(e) => {
            // Фокус — в поле названия; на телефоне клавиатура закрыла бы
            // действия — поле правят, нажав на него.
            if (!perms.edit || layout.narrow) e.preventDefault();
          }}
          // Действия окна не доходят до карточки и доски под ним.
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          onPointerDown={(e) => {
            e.stopPropagation();
            if (e.target === e.currentTarget) onClose();
          }}
          className={cn("fixed inset-0 z-50 outline-none", !armed && "pointer-events-none")}
        >
          <DialogPrimitive.Title className="sr-only">Задача «{row.title}»</DialogPrimitive.Title>
          <div
            ref={boxRef}
            style={{ top, left: layout.left, width: layout.width }}
            className={cn(
              "absolute flex items-start",
              layout.narrow
                ? "flex-col gap-3"
                : layout.flip
                  ? "flex-row-reverse gap-2"
                  : "flex-row gap-2",
            )}
          >
            <div
              className="flex shrink-0 flex-col items-start gap-2"
              style={{ width: layout.cardW }}
            >
              <div className="w-full rounded-xl bg-background p-3 shadow-lg">
                <TaskTagsLine tags={t.tags} className="mb-1.5" />
                {perms.edit ? (
                  <textarea
                    autoFocus={!layout.narrow}
                    aria-label="Название задачи"
                    value={title}
                    maxLength={300}
                    rows={3}
                    onFocus={(e) => e.currentTarget.select()}
                    onChange={(e) => setTitle(e.target.value.replace(/\n/g, " "))}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void saveTitle();
                      }
                    }}
                    className="field-sizing-content block min-h-16 w-full resize-none bg-transparent text-sm leading-snug font-medium outline-none"
                  />
                ) : (
                  <p className="text-sm leading-snug font-medium break-words">{row.title}</p>
                )}
              </div>
              {perms.edit && (
                <Button disabled={busy} onClick={() => void saveTitle()}>
                  Сохранить
                </Button>
              )}
            </div>
            <div
              className="max-h-[calc(100dvh-1rem)] min-w-0 overflow-y-auto"
              style={{ width: layout.narrow ? "100%" : SIDE_W }}
            >
              {side}
            </div>
          </div>
          {confirmDialog}
          <AskTextDialog ask={ask} onClose={() => setAsk(null)} />
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

/** Где встать: на месте карточки, действия справа (не влезают — слева, на телефоне — под ней). */
function usePlacement(rect: DOMRect) {
  const [vw] = useState(() => window.innerWidth);
  const narrow = vw < 640;
  if (narrow) {
    const width = vw - 24;
    return { narrow, flip: false, left: 12, top: 12, width, cardW: width };
  }
  const cardW = Math.max(rect.width, 256);
  const cardLeft = Math.min(Math.max(rect.left, GAP), vw - cardW - GAP);
  const width = cardW + GAP + SIDE_W;
  const flip = cardLeft + width > vw - GAP && cardLeft - GAP - SIDE_W >= GAP;
  return {
    narrow,
    flip,
    left: flip ? cardLeft - GAP - SIDE_W : Math.min(cardLeft, vw - width - GAP),
    top: rect.top,
    width,
    cardW,
  };
}

function Pill({
  icon: Icon,
  danger,
  disabled,
  onClick,
  children,
}: {
  icon?: ColumnAction["icon"];
  danger?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "flex items-center gap-2.5 rounded-lg bg-background px-3.5 py-2 text-sm font-medium shadow-sm transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-60",
        danger && "text-destructive",
      )}
    >
      {Icon && <Icon className="size-4 shrink-0" />}
      {children}
    </button>
  );
}

function Panel({
  title,
  onBack,
  children,
}: {
  title: string | null;
  onBack: () => void;
  children: ReactNode;
}) {
  return (
    <div className="rounded-xl bg-background p-3 shadow-lg">
      <div className="mb-2 flex items-center gap-1">
        <button
          type="button"
          aria-label="Назад к действиям"
          onClick={onBack}
          className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <ArrowLeft className="size-4" />
        </button>
        {title && <p className="text-sm font-semibold">{title}</p>}
      </div>
      {children}
    </div>
  );
}

function PanelRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="space-y-1">
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      {children}
    </div>
  );
}
