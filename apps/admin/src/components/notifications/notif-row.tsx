/**
 * Карточка уведомления на странице «Уведомления» (решение владельца
 * 2026-12-18: информативнее): значок раздела или аватарка автора со
 * значком раздела, что случилось (цветом — просрочено, срочно, отменено),
 * о чём — крупно (название задачи, встречи, чата), подробности плашками
 * (срок, проект, когда) и цитата (комментарий, сообщение, результат).
 * Разбор текста — `notifView` (lib/notifications/view.ts). Нажатие —
 * прочитано и переход по ссылке.
 */
import { format, formatDistanceToNowStrict, isToday } from "date-fns";
import { ru } from "date-fns/locale";
import {
  BarChart3,
  Bell,
  Cake,
  CalendarDays,
  CheckSquare,
  ChevronRight,
  Clock,
  FolderOpen,
  MessageSquare,
} from "lucide-react";

import { StaffAvatar } from "@/components/employee-photo";
import type { NotifItem } from "@/lib/notifications/data";
import type { NotifSectionKey } from "@/lib/notifications/present";
import { notifView, type NotifDetail, type NotifTone } from "@/lib/notifications/view";
import { cn } from "@/lib/utils";

function notifWhen(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (now.getTime() - d.getTime() < 60_000) return "только что";
  if (isToday(d) && now.getTime() - d.getTime() < 60 * 60_000)
    return formatDistanceToNowStrict(d, { locale: ru, addSuffix: true });
  // День виден из заголовка группы в ленте — в строке только время.
  return format(d, "HH:mm");
}

const SECTION_ICON: Record<NotifSectionKey, typeof Bell> = {
  tasks: CheckSquare,
  calendar: CalendarDays,
  chats: MessageSquare,
  company: Cake,
  analytics: BarChart3,
  other: Bell,
};

/** Тон значка раздела: у каждого раздела свой, узнаётся без подписи. */
const SECTION_TONE: Record<NotifSectionKey, string> = {
  tasks: "bg-sky-100 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300",
  calendar: "bg-violet-100 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300",
  chats: "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300",
  company: "bg-pink-100 text-pink-700 dark:bg-pink-500/15 dark:text-pink-300",
  analytics: "bg-indigo-100 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300",
  other: "bg-muted text-muted-foreground",
};

const KICKER_TONE: Record<NotifTone, string> = {
  danger: "text-destructive",
  warning: "text-amber-600 dark:text-amber-400",
  success: "text-emerald-600 dark:text-emerald-400",
  default: "text-muted-foreground",
};

const DANGER_ICON = "bg-destructive/10 text-destructive";

function DetailChip({ detail }: { detail: NotifDetail }) {
  const Icon =
    detail.kind === "deadline"
      ? Clock
      : detail.kind === "project"
        ? FolderOpen
        : detail.kind === "when"
          ? CalendarDays
          : null;
  return (
    <span
      className={cn(
        "inline-flex max-w-full items-center gap-1.5 rounded-md px-2 py-1 text-xs",
        detail.danger
          ? "bg-destructive/10 font-medium text-destructive"
          : "bg-muted text-foreground/80",
      )}
    >
      {Icon && <Icon className="size-3.5 shrink-0" />}
      {detail.label && <span className="shrink-0 text-muted-foreground">{detail.label}:</span>}
      <span className="truncate">{detail.value}</span>
    </span>
  );
}

export function NotifRow({ item, onOpen }: { item: NotifItem; onOpen: (item: NotifItem) => void }) {
  const unread = !item.read_at;
  const view = notifView(item);
  const Icon = SECTION_ICON[view.section];
  const iconTone =
    view.tone === "danger" && !item.actor_id ? DANGER_ICON : SECTION_TONE[view.section];
  const footer = [
    view.kicker === view.sectionLabel ? null : view.sectionLabel,
    item.actor_name?.trim(),
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <button
      type="button"
      onClick={() => onOpen(item)}
      className={cn(
        "group relative flex w-full items-start gap-3 overflow-hidden rounded-xl border bg-background p-3.5 text-left shadow-xs transition-[border-color,box-shadow] hover:border-foreground/20 hover:shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:gap-4 sm:p-4",
        // Непрочитанное — оттенок бренда, смешанный с фоном карточки: прежний
        // полупрозрачный bg-brand/[0.03] заменял непрозрачный фон, и сквозь
        // карточку просвечивал градиент страницы.
        unread && "border-brand/30 bg-[color-mix(in_oklab,var(--brand)_4%,var(--background))]",
      )}
    >
      {unread && <span aria-hidden className="absolute inset-y-0 left-0 w-1 bg-brand" />}

      {item.actor_id ? (
        <span className="relative shrink-0">
          <StaffAvatar
            value={item.actor_avatar}
            name={item.actor_name ?? item.title}
            className="size-11 text-sm"
          />
          <span
            className={cn(
              "absolute -bottom-1 -right-1 flex size-5 items-center justify-center rounded-full ring-2 ring-background",
              SECTION_TONE[view.section],
            )}
          >
            <Icon className="size-3" />
          </span>
        </span>
      ) : (
        <span
          className={cn("flex size-11 shrink-0 items-center justify-center rounded-full", iconTone)}
        >
          <Icon className="size-5" />
        </span>
      )}

      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <span
            className={cn("min-w-0 flex-1 truncate text-xs font-medium", KICKER_TONE[view.tone])}
          >
            {view.kicker}
            {item.count > 1 && (
              <span className="ml-1 font-normal text-muted-foreground" title="Сколько событий">
                ×{item.count}
              </span>
            )}
          </span>
          <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
            {unread && <span aria-label="Не прочитано" className="size-2 rounded-full bg-brand" />}
            {notifWhen(item.updated_at)}
          </span>
        </span>

        {view.subject && (
          <span
            className={cn(
              "mt-1 line-clamp-2 block break-words text-base leading-snug text-foreground",
              unread ? "font-semibold" : "font-medium",
            )}
          >
            {view.subject}
          </span>
        )}

        {view.details.length > 0 && (
          <span className="mt-2 flex flex-wrap gap-1.5">
            {view.details.map((d, i) => (
              <DetailChip key={i} detail={d} />
            ))}
          </span>
        )}

        {view.quote && (
          <span className="mt-2 line-clamp-3 block whitespace-pre-line break-words rounded-lg border-l-2 border-foreground/15 bg-muted/60 px-3 py-2 text-sm text-foreground/80">
            {view.quote.label && (
              <span className="font-medium text-foreground">{view.quote.label}: </span>
            )}
            {view.quote.text}
          </span>
        )}

        {footer && (
          <span className="mt-2 block truncate text-xs text-muted-foreground">{footer}</span>
        )}
      </span>

      {item.url && (
        <ChevronRight className="mt-3 size-4 shrink-0 self-center text-muted-foreground/50 transition-transform group-hover:translate-x-0.5 group-hover:text-muted-foreground max-sm:hidden" />
      )}
    </button>
  );
}
