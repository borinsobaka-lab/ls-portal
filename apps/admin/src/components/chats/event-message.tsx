/**
 * Карточка встречи в личной переписке: приглашение от того, кто позвал
 * (db/migrations/2026-12-26_l_calendar_chat_cards.sql). Данные — действующие:
 * встречу перенесли — здесь новое время, отменили — «Встреча отменена».
 * «Открыть встречу» ведёт туда же, куда уведомление: «Календарь» с карточкой.
 */
import { Link } from "@tanstack/react-router";
import { CalendarDays, CalendarOff, Repeat, Users } from "lucide-react";

import { CallProviderIcon } from "@/components/calendar/call-provider-icon";
import { MarkdownDescription } from "@/components/markdown-description";
import { Button } from "@/components/ui/button";
import { CALL_PROVIDER_LABEL, eventWhen, rruleText } from "@/lib/calendar/logic";
import type { ChatEventCard } from "@/lib/chats/types";
import { useTaskClock } from "@/lib/tasks/data";
import { cn } from "@/lib/utils";

const LABEL: Record<ChatEventCard["state"], string> = {
  active: "Приглашение на встречу",
  cancelled: "Встреча отменена",
  closed: "Встреча вам больше не доступна",
};

export function EventMessage({ event: e }: { event: ChatEventCard }) {
  const { tz } = useTaskClock();
  const active = e.state === "active";
  const Icon = active ? CalendarDays : CalendarOff;
  return (
    <div className="w-72 max-w-full space-y-2">
      <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <Icon className="size-4 shrink-0" />
        {LABEL[e.state]}
      </p>
      <div className="space-y-1">
        <p
          className={cn(
            "text-base leading-snug font-semibold break-words",
            !active && "text-muted-foreground line-through",
          )}
        >
          {e.title}
        </p>
        <p className={cn("text-sm", !active && "text-muted-foreground")}>{eventWhen(e, tz)}</p>
      </div>
      {active && (
        <>
          <div className="space-y-1 text-sm text-muted-foreground">
            {e.rrule && (
              <p className="flex items-start gap-1.5">
                <Repeat className="mt-0.5 size-4 shrink-0" />
                {rruleText(e.rrule, e.day_from)}
              </p>
            )}
            {e.video && (
              <p className="flex items-center gap-1.5">
                <CallProviderIcon provider={e.call_provider ?? "meet"} className="size-4" />
                Звонок в {CALL_PROVIDER_LABEL[e.call_provider ?? "meet"]}
              </p>
            )}
            <p className="flex items-center gap-1.5">
              <Users className="size-4 shrink-0" />
              Участников: {e.attendees}
            </p>
          </div>
          {e.description && (
            <div className="line-clamp-4">
              <MarkdownDescription text={e.description} />
            </div>
          )}
          <Button asChild className="w-full">
            <Link to="/calendar" search={{ event: e.id, at: e.at ?? undefined }}>
              Открыть встречу
            </Link>
          </Button>
        </>
      )}
    </div>
  );
}
