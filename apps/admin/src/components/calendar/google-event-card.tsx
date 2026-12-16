/**
 * Карточка события из Google Календаря (интеграция, «Календарь» →
 * «Интеграция»): только просмотр — когда, где, описание, ссылка на
 * видеовстречу Google и «Открыть в Google» (править — там).
 */
import { ExternalLink, MapPin, Video } from "lucide-react";

import { Linkified } from "@/components/calendar/event-card";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { googleColor, type GoogleCalendarInfo, type GoogleOccurrence } from "@/lib/calendar/google";
import { eventWhen } from "@/lib/calendar/logic";
import { safeHref } from "@/lib/chats/content";
import { useTaskClock } from "@/lib/tasks/data";

export function GoogleEventDialog({
  event,
  calendar,
  onClose,
}: {
  event: GoogleOccurrence | null;
  calendar: GoogleCalendarInfo | null;
  onClose: () => void;
}) {
  const { tz } = useTaskClock();
  const e = event;
  const open = safeHref(e?.html_link ?? "");
  const meet = safeHref(e?.meet_link ?? "");
  return (
    <Dialog open={!!e} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex flex-col gap-0 p-0 sm:max-w-lg">
        {e && (
          <>
            <DialogHeader className="border-b px-4 py-4 sm:px-6">
              <DialogTitle className="pr-6">{e.title}</DialogTitle>
              <DialogDescription>
                {eventWhen(
                  {
                    start: e.start,
                    end: e.end,
                    all_day: e.all_day,
                    day_from: e.day_from ?? "",
                    day_to: e.day_to ?? e.day_from ?? "",
                  },
                  tz,
                )}
              </DialogDescription>
            </DialogHeader>
            <DialogBody className="space-y-3 text-sm">
              <div className="flex items-center gap-2 text-muted-foreground">
                <span
                  aria-hidden
                  className="size-2.5 shrink-0 rounded-full"
                  style={{ background: googleColor(calendar?.color) }}
                />
                Google Календарь{calendar ? ` · ${calendar.name}` : ""}
              </div>
              {e.location && (
                <div className="flex items-start gap-2">
                  <MapPin className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 break-words">
                    <Linkified text={e.location} />
                  </span>
                </div>
              )}
              {meet && (
                <div className="flex items-center gap-2">
                  <Video className="size-4 shrink-0 text-muted-foreground" />
                  <a
                    href={meet}
                    target="_blank"
                    rel="noreferrer"
                    className="break-all text-brand-on-light underline underline-offset-2"
                  >
                    Видеовстреча Google Meet
                  </a>
                </div>
              )}
              {e.description && (
                <p className="whitespace-pre-wrap break-words">
                  <Linkified text={e.description} />
                </p>
              )}
              <p className="text-xs text-muted-foreground">
                Событие из Google — изменить или удалить его можно в Google Календаре.
              </p>
            </DialogBody>
            <DialogFooter>
              <Button variant="outline" onClick={onClose}>
                Закрыть
              </Button>
              {open && (
                <Button asChild>
                  <a href={open} target="_blank" rel="noreferrer">
                    <ExternalLink className="size-4" /> Открыть в Google
                  </a>
                </Button>
              )}
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
