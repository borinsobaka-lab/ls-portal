/**
 * Уведомление на странице «Уведомления» — строка списка (решение владельца
 * 2026-12-24: карточки были перегружены): значок вида, о чём, под ним одной
 * серой строкой что случилось, кто (с аватаркой), срок; справа время и кнопки «Прочитано»
 * и «Перейти». Новое — оранжевая полоска слева и жирное название; красное —
 * только просрочка. Разбор текста — `notifView` / `notifLine`
 * (lib/notifications/view.ts). Нажатие на строку — то же, что «Перейти».
 */
import { format } from "date-fns";
import { ru } from "date-fns/locale";
import {
  AlarmClock,
  AtSign,
  BarChart3,
  Bell,
  Bot,
  Cake,
  CalendarClock,
  CalendarDays,
  CalendarPlus,
  Check,
  CheckSquare,
  CircleCheck,
  Clock,
  Eye,
  FileText,
  Megaphone,
  MessageSquare,
  RefreshCw,
  AlertTriangle,
  Undo2,
  UserCheck,
} from "lucide-react";

import { StaffAvatar } from "@/components/employee-photo";
import { CodeSquare } from "@/components/nav-icons";
import { Button } from "@/components/ui/button";
import type { NotifItem } from "@/lib/notifications/data";
import type { NotifSectionKey } from "@/lib/notifications/present";
import { notifLine, notifView } from "@/lib/notifications/view";
import { NOTIFICATIONS_URL } from "@/lib/nav-sections";
import { cn } from "@/lib/utils";

/** Значок вида: по нему видно, что случилось, ещё до чтения. */
const KIND_ICON: Record<string, typeof Bell> = {
  "portal.agent": Bot,
  "dev.comment": MessageSquare,
  "task.comment": MessageSquare,
  "task.review": Eye,
  "task.status": RefreshCw,
  "task.returned": Undo2,
  "task.soon": Clock,
  "task.overdue": AlarmClock,
  "task.digest": AlarmClock,
  "task.reminder": Bell,
  "task.done": CircleCheck,
  "task.accepted": CircleCheck,
  "task.result": FileText,
  "task.deadline": CalendarClock,
  "cal.invite": CalendarPlus,
  "cal.change": CalendarClock,
  "cal.remind": Bell,
  "cal.reply": UserCheck,
  "chat.mention": AtSign,
  "chat.channel": Megaphone,
  "chat.ack": Eye,
  "chat.scheduled": AlertTriangle,
};

/** Вида нет в списке выше — значок раздела. */
const SECTION_ICON: Record<NotifSectionKey, typeof Bell> = {
  tasks: CheckSquare,
  calendar: CalendarDays,
  chats: MessageSquare,
  company: Cake,
  analytics: BarChart3,
  account: Bot,
  dev: CodeSquare,
  other: Bell,
};

export function NotifRow({
  item,
  onOpen,
  onRead,
}: {
  item: NotifItem;
  onOpen: (item: NotifItem) => void;
  onRead: (item: NotifItem) => void;
}) {
  const unread = !item.read_at;
  const view = notifView(item);
  const line = notifLine(view, item.actor_name);
  const Icon = KIND_ICON[item.kind] ?? SECTION_ICON[view.section];
  const canOpen = !!item.url && item.url !== NOTIFICATIONS_URL;
  const updated = new Date(item.updated_at);
  const red = view.overdue && "text-destructive";
  const count = item.count > 1 && (
    <span className="font-normal text-muted-foreground" title="Сколько событий">
      {" "}
      ×{item.count}
    </span>
  );

  // От другого человека — его аватарка: кто поставил, пригласил, написал.
  const avatar = item.actor_id && item.actor_name && (
    <StaffAvatar
      value={item.actor_avatar}
      name={item.actor_name}
      className="mr-1 inline-flex size-5 align-middle text-[0.5rem]"
    />
  );

  return (
    <li className="relative flex items-start gap-3 py-3 pr-3 pl-4 transition-colors hover:bg-muted/50">
      {unread && <span aria-hidden className="absolute inset-y-0 left-0 w-1 bg-orange-500" />}
      <Icon aria-hidden className={cn("mt-0.5 size-4 shrink-0 text-muted-foreground", red)} />

      <div className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:items-center sm:gap-4">
        {/* Нажимается вся строка (after:inset-0), кнопки справа — поверх. */}
        <button
          type="button"
          onClick={() => onOpen(item)}
          className="min-w-0 flex-1 text-left after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
        >
          <span
            className={cn(
              "line-clamp-2 text-sm leading-snug break-words sm:line-clamp-1",
              unread ? "font-semibold" : "text-foreground/80",
              !line.event && red,
            )}
          >
            {unread && <span className="sr-only">Новое: </span>}
            {line.title}
            {!line.event && count}
          </span>
          {(line.event || line.actor || line.meta.length > 0) && (
            <span className="mt-0.5 line-clamp-2 text-xs leading-5 break-words text-muted-foreground sm:line-clamp-1">
              {/* Имя уже в тексте события («Анна не придёт») — аватарка перед ним. */}
              {!line.actor && avatar}
              {line.event && <span className={cn(red)}>{line.event}</span>}
              {line.event && count}
              {line.actor && (
                <>
                  {line.event && " · "}
                  <span className="whitespace-nowrap">
                    {avatar}
                    {line.actor}
                  </span>
                </>
              )}
              {line.meta.length > 0 && (line.event || line.actor) && " · "}
              {line.meta.join(" · ")}
            </span>
          )}
          {line.quote && (
            <span className="mt-0.5 line-clamp-1 text-xs break-words text-foreground/80">
              {line.quote}
            </span>
          )}
        </button>

        <div className="flex shrink-0 items-center gap-1.5 sm:justify-end">
          <time
            dateTime={item.updated_at}
            title={format(updated, "d MMMM yyyy, HH:mm", { locale: ru })}
            className="mr-auto text-xs text-muted-foreground tabular-nums sm:mr-1.5"
          >
            {format(updated, "HH:mm")}
          </time>
          {unread && (
            <Button
              variant="ghost"
              size="xs"
              className="relative z-10"
              onClick={() => onRead(item)}
            >
              <Check /> Прочитано
            </Button>
          )}
          {canOpen && (
            <Button
              variant="outline"
              size="xs"
              className="relative z-10"
              onClick={() => onOpen(item)}
            >
              Перейти
            </Button>
          )}
        </div>
      </div>
    </li>
  );
}
