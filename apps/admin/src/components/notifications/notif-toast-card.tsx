/**
 * Карточка всплывающего уведомления открытого портала: аватарка и имя
 * написавшего, раздел, что случилось. Показывает её use-notif-toasts.tsx.
 */
import { Bell, X } from "lucide-react";

import { StaffAvatar } from "@/components/employee-photo";
import { notifBodyWithActor, notifSection, type NotifLiveEvent } from "@/lib/notifications/present";

export function NotifToast({
  event,
  onOpen,
  onClose,
}: {
  event: NotifLiveEvent;
  onOpen: () => void;
  onClose: () => void;
}) {
  const body = notifBodyWithActor(event);
  const count = event.count ?? 1;
  return (
    <div className="pointer-events-auto relative w-[min(22.5rem,calc(100vw-2rem))] overflow-hidden rounded-xl border bg-background text-foreground shadow-lg">
      <button
        type="button"
        onClick={onOpen}
        className="flex w-full items-start gap-3 rounded-xl p-3 pr-9 text-left transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {event.actor_id ? (
          <StaffAvatar
            value={event.actor_avatar}
            name={event.actor_name ?? event.title}
            className="size-10 shrink-0 text-xs"
          />
        ) : (
          <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
            <Bell className="size-4" />
          </span>
        )}
        <span className="min-w-0 flex-1">
          <span className="block text-xs text-muted-foreground">
            {notifSection(event.kind).label}
          </span>
          <span className="block truncate text-sm font-semibold">
            {event.title}
            {count > 1 && <span className="ml-1 font-normal text-muted-foreground">· {count}</span>}
          </span>
          {body && (
            <span className="mt-0.5 line-clamp-3 block whitespace-pre-line text-sm text-muted-foreground">
              {body}
            </span>
          )}
        </span>
      </button>
      <button
        type="button"
        aria-label="Закрыть уведомление"
        onClick={onClose}
        className="absolute right-1.5 top-1.5 flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <X className="size-4" />
      </button>
    </div>
  );
}
