/**
 * Общие части канбан-досок задач (решения владельца 2026-12-17, по образцу его
 * таск-трекера): колонка-этап — название, число задач в этапе и «⋯» с
 * действиями (переименовать, сдвинуть влево / вправо, сортировать по сроку /
 * по дате создания, удалить; у своих этапов «Моего плана» — цвет, полоска
 * сверху колонки, решение владельца 2026-12-18); справа от этапов — плашка
 * «Добавить этап»;
 * карточка — название, внизу слева срок (просроченный — красным) и значки
 * (описание, комментарии — красным, если есть новые, чек-лист, срочно),
 * внизу справа — аватарка исполнителя. Наведение карточку не меняет, нажатие
 * открывает задачу; в руке карточка наклоняется (`lib/board-drag.ts`). На
 * телефоне карточку тащат пальцем — подержать и повести
 * (`lib/board-touch-drag.ts`). Правая кнопка (на телефоне — подержать и
 * отпустить) — окно быстрой правки карточки (`card-quick-edit.tsx`: название,
 * метки, участники, срок, перенос, копия, удаление).
 * Пользуются канбан проекта (`project-page.tsx`), «Мой план»
 * (`plan-board.tsx`). Доску листают вбок, зажав мышь на пустом месте
 * (`BoardScroller`, решение владельца 2026-12-18): у мыши на Windows нет
 * прокрутки вбок; нажатие на карточку — по-прежнему её перенос.
 */
import {
  Children,
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type ReactNode,
} from "react";
import {
  AlignLeft,
  CalendarDays,
  Check,
  X,
  ListChecks,
  MessageSquare,
  MoreHorizontal,
  Plus,
  Repeat,
} from "lucide-react";

import { StaffAvatar } from "@/components/employee-photo";
import { useChunkedList } from "@/hooks/use-chunked-list";
import { useDragScroll } from "@/hooks/use-drag-scroll";
import { FieldHint } from "@/components/ui/field-hint";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { CardQuickEdit, type CardMenu } from "@/components/tasks/card-quick-edit";
import { NewCommentsBadge } from "@/components/tasks/task-bits";
import { TaskTagsLine } from "@/components/tasks/task-tags";
import { BOARD_DRAG_SOURCE_CLASS, endBoardDrag, startBoardDrag } from "@/lib/board-drag";
import {
  BOARD_TOUCH_BEFORE_CLASS,
  BOARD_TOUCH_OVER_CLASS,
  useBoardTouchDrag,
  useCoarsePointer,
} from "@/lib/board-touch-drag";
import { usePeople } from "@/lib/chats/people";
import { assigneeOf, creatorOf, formatDeadline, freshComments, isOverdue } from "@/lib/tasks/logic";
import { STAGE_COLORS, stageColorHex, type ColumnAction } from "@/lib/tasks/board";
import type { TaskRow } from "@/lib/tasks/types";
import { cn } from "@/lib/utils";

// ---- Колонка ---------------------------------------------------------------------

export function BoardColumn({
  title,
  tip,
  color,
  onColor,
  count,
  over,
  actions,
  renaming,
  onRename,
  onCancelRename,
  isPending,
  compact,
  empty,
  onDragOver,
  onDragLeave,
  onDrop,
  dropKey,
  ordered,
  hasMore,
  onLoadMore,
  children,
}: {
  title: string;
  /** Как работает этап с заложенной логикой — «?» после названия. */
  tip?: ReactNode;
  /** Цвет этапа (ключ `STAGE_COLORS`) — полоска сверху колонки. */
  color?: string | null;
  /** Можно выбрать цвет — блок «Изменить цвет этапа» в «⋯». */
  onColor?: (color: string | null) => void;
  count: number;
  /** Над колонкой несут карточку. */
  over?: boolean;
  /** Пункты «⋯»; пусто — меню нет. */
  actions?: (ColumnAction | "-")[];
  renaming?: boolean;
  onRename?: (title: string) => void;
  onCancelRename?: () => void;
  isPending?: boolean;
  compact?: boolean;
  /** Подсказка пустой колонки. */
  empty?: string;
  onDragOver?: (e: DragEvent<HTMLElement>) => void;
  onDragLeave?: (e: DragEvent<HTMLElement>) => void;
  onDrop?: (e: DragEvent<HTMLElement>) => void;
  /** Ключ колонки для перетаскивания пальцем (`lib/board-touch-drag.ts`). */
  dropKey?: string;
  /** В колонке важен порядок карточек — пальцем можно поставить между ними. */
  ordered?: boolean;
  /** На сервере есть ещё карточки колонки (завершённые): догрузить при прокрутке. */
  hasMore?: boolean;
  onLoadMore?: () => void;
  children?: ReactNode;
}) {
  // Карточки — частями (hooks/use-chunked-list.ts).
  const items = Children.toArray(children);
  const { limit, more, sentinelRef } = useChunkedList({
    total: items.length,
    hasMore,
    onLoadMore,
    paused: isPending,
  });
  const stripe = stageColorHex(color);
  return (
    <section
      aria-label={title}
      data-board-drop={dropKey}
      data-board-ordered={ordered ? "" : undefined}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      className={cn(
        "flex w-72 shrink-0 flex-col self-start overflow-hidden rounded-xl border bg-muted transition-colors",
        BOARD_TOUCH_OVER_CLASS,
        over && "border-chat-accent bg-chat-accent-soft",
      )}
    >
      {/* Место под полоску — и без цвета: названия этапов стоят на одной линии. */}
      <div aria-hidden className="h-1.5 shrink-0" style={{ background: stripe ?? undefined }} />
      <header className="flex min-h-11 items-center gap-2 py-1.5 pr-1.5 pl-3">
        {renaming && onRename ? (
          <RenameInput value={title} onSave={onRename} onCancel={() => onCancelRename?.()} />
        ) : (
          <h3 className="min-w-0 truncate text-sm font-semibold" title={title}>
            {title}
          </h3>
        )}
        {!renaming && tip && <FieldHint>{tip}</FieldHint>}
        {!renaming && (
          <span
            className="shrink-0 text-sm text-muted-foreground tabular-nums"
            aria-label={`Задач: ${count}`}
          >
            {count}
            {hasMore ? "+" : ""}
          </span>
        )}
        {!renaming && actions && actions.length > 0 && (
          <ColumnMenu
            label={`Действия с этапом «${title}»`}
            actions={actions}
            color={color ?? null}
            onColor={onColor}
          />
        )}
      </header>
      <div className={cn("flex flex-col gap-2 px-2 pb-2", compact ? "min-h-10" : "min-h-24")}>
        {isPending ? (
          Array.from({ length: 2 }, (_, i) => <Skeleton key={i} className="h-16 w-full" />)
        ) : count === 0 && empty ? (
          <p className="px-1 py-3 text-center text-xs text-muted-foreground">{empty}</p>
        ) : (
          <>
            {items.slice(0, limit)}
            {more && (
              <div ref={sentinelRef} className="flex justify-center py-1">
                <Skeleton className="h-16 w-full" />
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}

function RenameInput({
  value,
  onSave,
  onCancel,
}: {
  value: string;
  onSave: (title: string) => void;
  onCancel: () => void;
}) {
  const [v, setV] = useState(value);
  const done = useRef(false);
  const finish = (save: boolean) => {
    if (done.current) return;
    done.current = true;
    const t = v.trim();
    if (save && t && t !== value) onSave(t);
    else onCancel();
  };
  return (
    <Input
      autoFocus
      aria-label="Название этапа"
      maxLength={60}
      value={v}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => finish(true)}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          finish(true);
        } else if (e.key === "Escape") {
          e.preventDefault();
          finish(false);
        }
      }}
      className="h-8 min-w-0 flex-1"
    />
  );
}

function ColumnMenu({
  label,
  actions,
  color,
  onColor,
}: {
  label: string;
  actions: (ColumnAction | "-")[];
  color: string | null;
  onColor?: (color: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  // Цвет — перед «Удалить этап» (последней группой пунктов), как в образце владельца.
  const cut =
    onColor && actions.length > 1 && actions[actions.length - 2] === "-"
      ? actions.length - 2
      : actions.length;
  const main = actions.slice(0, cut);
  const tail = actions.slice(cut);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={label}
          title="Действия с этапом"
          className="ml-auto shrink-0 rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <MoreHorizontal className="size-4" />
        </button>
      </PopoverTrigger>
      <PopoverContent mobileSheet align="end" className="w-64 p-1">
        <p className="px-2.5 pt-1 pb-1.5 text-xs font-medium text-muted-foreground">
          Действия с этапом
        </p>
        <MenuRows items={main} onPick={() => setOpen(false)} />
        {onColor && (
          <>
            <div role="separator" className="my-1 h-px bg-border" />
            <p className="px-2.5 pt-1 pb-1.5 text-xs font-medium text-muted-foreground">
              Изменить цвет этапа
            </p>
            <div className="grid grid-cols-5 gap-1.5 px-2.5 pb-1.5">
              {STAGE_COLORS.map((c) => (
                <button
                  key={c.key}
                  type="button"
                  title={c.label}
                  aria-label={`Цвет: ${c.label}`}
                  aria-pressed={color === c.key}
                  onClick={() => {
                    setOpen(false);
                    onColor(c.key);
                  }}
                  className={cn(
                    "flex h-7 items-center justify-center rounded-md text-white transition-transform hover:scale-105 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                    color === c.key &&
                      "ring-2 ring-foreground/70 ring-offset-1 ring-offset-popover",
                  )}
                  style={{ background: c.hex }}
                >
                  {color === c.key && <Check className="size-4" />}
                </button>
              ))}
            </div>
            <div className="px-2.5 pb-1.5">
              <button
                type="button"
                disabled={!color}
                onClick={() => {
                  setOpen(false);
                  onColor(null);
                }}
                className="flex h-8 w-full items-center justify-center gap-1.5 rounded-md bg-muted text-sm text-muted-foreground hover:text-foreground disabled:opacity-50"
              >
                <X className="size-3.5" /> Без цвета
              </button>
            </div>
          </>
        )}
        <MenuRows items={tail} onPick={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}

function MenuRows({ items, onPick }: { items: (ColumnAction | "-")[]; onPick: () => void }) {
  return items.map((it, i) =>
    it === "-" ? (
      <div key={`sep-${i}`} role="separator" className="my-1 h-px bg-border" />
    ) : (
      <button
        key={it.label}
        type="button"
        onClick={() => {
          onPick();
          it.run();
        }}
        className={cn(
          "flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-sm hover:bg-muted",
          it.danger && "text-destructive",
        )}
      >
        {it.icon ? <it.icon className="size-4 shrink-0" /> : <span className="size-4 shrink-0" />}
        <span className="min-w-0 flex-1">{it.label}</span>
        {it.checked && <Check className="size-4 shrink-0 text-muted-foreground" />}
      </button>
    ),
  );
}

// ---- «Добавить этап» -------------------------------------------------------------

export function AddStageTile({
  onAdd,
  disabled,
}: {
  onAdd: (title: string) => Promise<unknown> | void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [v, setV] = useState("");
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (open) ref.current?.focus();
  }, [open]);
  if (!open)
    return (
      <button
        type="button"
        disabled={disabled}
        title={disabled ? "Этапов уже максимум" : undefined}
        onClick={() => setOpen(true)}
        className="flex h-11 w-72 shrink-0 items-center gap-2 self-start rounded-xl border border-dashed bg-muted/20 px-3 text-sm font-medium text-muted-foreground hover:bg-muted/50 hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
      >
        <Plus className="size-4" /> Добавить этап
      </button>
    );
  const submit = async () => {
    const t = v.trim();
    if (!t) return;
    await onAdd(t);
    setV("");
    ref.current?.focus();
  };
  return (
    <form
      className="flex w-72 shrink-0 flex-col gap-2 self-start rounded-xl border bg-muted p-2"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <Input
        ref={ref}
        aria-label="Название этапа"
        placeholder="Название этапа"
        maxLength={60}
        value={v}
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            setOpen(false);
            setV("");
          }
        }}
      />
      <div className="flex gap-2">
        <button
          type="submit"
          className="btn-pressed rounded-full bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground disabled:opacity-50"
          disabled={!v.trim()}
        >
          Добавить
        </button>
        <button
          type="button"
          className="rounded-full px-3 py-1.5 text-sm text-muted-foreground hover:bg-muted"
          onClick={() => {
            setOpen(false);
            setV("");
          }}
        >
          Отмена
        </button>
      </div>
    </form>
  );
}

// ---- Карточка --------------------------------------------------------------------

export const BoardTaskCard = memo(function BoardTaskCard({
  task: t,
  tz,
  draggable,
  dropBefore,
  onOpen,
  onDragStart,
  onDragEnd,
  onDragOverCard,
  onTouchDrop,
  menuFor,
  note,
  noteTone = "muted",
  noteTitle,
  avatar = "assignee",
}: {
  task: TaskRow;
  tz: string;
  draggable: boolean;
  /**
   * Строка под названием: «Проверяет: …», «Вернули на доработку: …».
   * Строкой, не объектом — карточка (memo) не перерисовывается зря.
   */
  note?: string;
  noteTone?: "muted" | "warning";
  /** Полный текст пометки — в подсказке. */
  noteTitle?: string;
  /** Чья аватарка на карточке: в «Моём плане» исполнитель — всегда вы, там — кто поставил. */
  avatar?: "assignee" | "creator";
  /** Линия «встанет сюда» над карточкой (доски с порядком внутри колонки). */
  dropBefore?: boolean;
  onOpen: (n: number) => void;
  onDragStart?: (t: TaskRow) => void;
  onDragEnd?: () => void;
  onDragOverCard?: (t: TaskRow) => void;
  /**
   * Отпустили пальцем над колонкой (`BoardColumn dropKey`): её ключ и задача,
   * перед которой встать (id; null — в конец).
   */
  onTouchDrop?: (t: TaskRow, dropKey: string, beforeId: string | null) => void;
  /**
   * Меню карточки по правой кнопке; на телефоне — подержать карточку и
   * отпустить, не сдвигая: окно быстрой правки (`card-quick-edit.tsx`) с
   * действиями доски («Переместить в этап»…). Зовётся при открытии меню.
   */
  menuFor?: (t: TaskRow) => CardMenu;
}) {
  const { name, person } = usePeople();
  const who = avatar === "creator" ? creatorOf(t) : assigneeOf(t);
  const done = t.status === "done";
  const late = !done && isOverdue(t);
  const comments = t.comments_count ?? 0;
  const fresh = freshComments(t);
  const coarse = useCoarsePointer();
  // Окно быстрой правки: где стоит карточка и что доска добавляет в меню.
  const [quick, setQuick] = useState<{ rect: DOMRect; menu: CardMenu } | null>(null);
  const openQuick = () => {
    const el = cardRef.current;
    if (!el || !menuFor) return;
    setQuick({ rect: el.getBoundingClientRect(), menu: menuFor(t) });
  };
  const touch = useBoardTouchDrag<HTMLDivElement>({
    enabled: draggable && !!onTouchDrop,
    onDrop: (key, before) => onTouchDrop?.(t, key, before),
    onHoldRelease: menuFor ? () => openQuick() : undefined,
  });
  const cardRef = useRef<HTMLDivElement | null>(null);
  const touchRef = touch.ref;
  const setCardRef = useCallback(
    (el: HTMLDivElement | null) => {
      cardRef.current = el;
      touchRef(el);
    },
    [touchRef],
  );
  const card = (
    <div
      ref={setCardRef}
      role="button"
      tabIndex={0}
      // Пальцем тащит useBoardTouchDrag: «родное» перетаскивание iPhone ему мешало.
      draggable={draggable && !coarse}
      data-board-card={t.id}
      aria-label={t.title}
      onClick={() => {
        if (touch.consumeClick()) return;
        onOpen(t.number);
      }}
      onPointerDown={(e) => {
        // Долгое нажатие решает useBoardTouchDrag — таймер меню Radix (700 мс) не нужен.
        if (e.pointerType === "touch") e.preventDefault();
      }}
      onContextMenu={(e) => {
        // «Родное» меню долгого нажатия Android — пока карточку держат пальцем.
        if (touch.touchBusy()) {
          e.preventDefault();
          return;
        }
        if (!menuFor) return;
        e.preventDefault();
        openQuick();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen(t.number);
        }
      }}
      onDragStart={(e) => {
        e.dataTransfer.setData("text/plain", String(t.number));
        startBoardDrag(e);
        onDragStart?.(t);
      }}
      onDragEnd={(e) => {
        endBoardDrag(e);
        onDragEnd?.();
      }}
      onDragOver={
        onDragOverCard
          ? (e) => {
              e.preventDefault();
              e.stopPropagation();
              onDragOverCard(t);
            }
          : undefined
      }
      className={cn(
        // Карточки за краем экрана браузер не раскладывает и не рисует (в колонке их сотни).
        "relative cursor-pointer rounded-lg border bg-background p-3 text-sm shadow-xs outline-none select-none [-webkit-touch-callout:none] [contain-intrinsic-size:auto_4.5rem] [content-visibility:auto] focus-visible:ring-2 focus-visible:ring-ring",
        BOARD_DRAG_SOURCE_CLASS,
        BOARD_TOUCH_BEFORE_CLASS,
        dropBefore &&
          "before:absolute before:inset-x-0 before:-top-1.5 before:h-0.5 before:rounded before:bg-chat-accent",
      )}
    >
      <TaskTagsLine tags={t.tags} className="mb-1.5" />
      <p
        className={cn(
          "leading-snug font-medium break-words",
          done && "text-muted-foreground line-through",
        )}
      >
        {t.urgent && !done && (
          <span
            title="Срочно"
            aria-label="Срочно"
            className="mr-1.5 inline-flex size-4 items-center justify-center rounded-full bg-destructive align-[-2px] text-[11px] leading-none font-bold text-white"
          >
            !
          </span>
        )}
        {t.title}
      </p>
      {note && (
        <p
          className={cn(
            "mt-1.5 line-clamp-2 text-xs break-words",
            noteTone === "warning"
              ? "rounded bg-amber-500/10 px-1.5 py-1 text-amber-700 dark:text-amber-300"
              : "text-muted-foreground",
          )}
          title={noteTitle ?? note}
        >
          {note}
        </p>
      )}
      <div className="mt-2.5 flex min-h-6 flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted-foreground">
        {t.deadline && (
          <span
            className={cn(
              "inline-flex min-w-0 items-center gap-1",
              late && "rounded bg-destructive/10 px-1 py-0.5 font-medium text-destructive",
            )}
            title={late ? "Срок прошёл" : "Срок"}
          >
            <CalendarDays className="size-3.5 shrink-0" />
            <span className="truncate">{formatDeadline(t.deadline, tz)}</span>
          </span>
        )}
        {t.has_description && (
          <span title="Есть описание" aria-label="Есть описание" className="inline-flex">
            <AlignLeft className="size-3.5" />
          </span>
        )}
        {fresh > 0 ? (
          <NewCommentsBadge short count={fresh} />
        ) : (
          comments > 0 && (
            <span className="inline-flex items-center gap-0.5" title={`Комментариев: ${comments}`}>
              <MessageSquare className="size-3.5" />
              {comments}
            </span>
          )
        )}
        {t.check_total > 0 && (
          <span
            className={cn(
              "inline-flex items-center gap-0.5",
              t.check_done === t.check_total && "text-emerald-600 dark:text-emerald-400",
            )}
            title={`Чек-лист: ${t.check_done} из ${t.check_total}`}
          >
            <ListChecks className="size-3.5" />
            {t.check_done}/{t.check_total}
          </span>
        )}
        {t.recurrence_id && (
          <span title="Регулярная задача" aria-label="Регулярная задача" className="inline-flex">
            <Repeat className="size-3.5" />
          </span>
        )}
        {who && (
          <span
            className="ml-auto shrink-0"
            title={`${avatar === "creator" ? "Поставил" : "Исполнитель"}: ${name(who)}`}
          >
            <StaffAvatar
              value={person(who)?.avatar_url ?? null}
              name={name(who)}
              className="size-6 text-xs"
            />
          </span>
        )}
      </div>
    </div>
  );
  return (
    <>
      {card}
      {quick && (
        <CardQuickEdit
          task={t}
          rect={quick.rect}
          menu={quick.menu}
          onOpen={onOpen}
          onClose={() => setQuick(null)}
        />
      )}
    </>
  );
});

export type { CardMenu };

/** Строка этапов доски: прокрутка вбок колесом, тачпадом и «зажал и тяни» мышью. */
export function BoardScroller({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useDragScroll(ref);
  return (
    <div ref={ref} className="-mx-1 flex gap-3 overflow-x-auto px-1 pb-2">
      {children}
    </div>
  );
}
