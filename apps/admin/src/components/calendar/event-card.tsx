/**
 * Карточка события календаря: когда, где, участники и их ответы, мой ответ
 * «Приду / Возможно / Не приду», мои напоминания, правка и удаление
 * (повторение или вся серия). Чата у встречи нет (решение владельца
 * 2026-12-17); звонок — переключатель в событии и «Подключиться» здесь:
 * LadyFitPro — окно портала (комната Kinescope одна на событие,
 * lib/calendar/call.functions.ts), Zoom и Телемост — новая вкладка со ссылкой встречи.
 */
import { useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Clock, Copy, HelpCircle, Loader2, Pencil, Repeat, Trash2, X } from "lucide-react";
import { toast } from "sonner";

import { CallProviderIcon } from "@/components/calendar/call-provider-icon";
import { ReminderPicker, type EventDraft } from "@/components/calendar/event-form";
import { MarkdownDescription } from "@/components/markdown-description";
import { useConfirm } from "@/components/confirm-dialog";
import { PersonButton } from "@/components/people/person-card";
import { PersonLine } from "@/components/tasks/task-bits";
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
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { calEventQuery, deleteEvent, respondEvent, saveMyReminders } from "@/lib/calendar/data";
import { joinEventCall } from "@/lib/calendar/call.functions";
import { CALL_ACCOUNTS, eventMeeting, type ExternalProvider } from "@/lib/calendar/call-accounts";
import { setEventCall } from "@/lib/calendar/event-call";
import {
  CALL_PROVIDER_LABEL,
  callTitle,
  calErrorText,
  durationLabel,
  eventColor,
  eventWhen,
  RESPONSE_LABEL,
  rruleText,
} from "@/lib/calendar/logic";
import type { CalEvent, EventMeeting, Response } from "@/lib/calendar/types";
import { copyText } from "@/lib/copy-text";
import { useTaskClock } from "@/lib/tasks/data";

const RESPONSE_ICON: Record<Response, ReactNode> = {
  accepted: <Check className="size-3.5 text-emerald-600" />,
  declined: <X className="size-3.5 text-red-600" />,
  maybe: <HelpCircle className="size-3.5 text-amber-600" />,
  pending: <Clock className="size-3.5 text-muted-foreground" />,
};

export function EventCardDialog({
  target,
  onClose,
  onEdit,
}: {
  target: { id: string; occ: string | null } | null;
  onClose: () => void;
  onEdit: (draft: EventDraft) => void;
}) {
  return (
    <Dialog open={!!target} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex flex-col gap-0 p-0 sm:max-w-lg">
        {target && (
          <EventCardBody
            key={`${target.id}:${target.occ}`}
            id={target.id}
            occ={target.occ}
            onClose={onClose}
            onEdit={onEdit}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function EventCardBody({
  id,
  occ,
  onClose,
  onEdit,
}: {
  id: string;
  occ: string | null;
  onClose: () => void;
  onEdit: (draft: EventDraft) => void;
}) {
  const { data: e, isPending, error } = useQuery(calEventQuery(id, occ));
  if (isPending) {
    return (
      <>
        <DialogHeader>
          <DialogTitle className="sr-only">Событие</DialogTitle>
          <DialogDescription className="sr-only">Загрузка</DialogDescription>
          <Skeleton className="h-6 w-2/3" />
          <Skeleton className="h-4 w-1/2" />
        </DialogHeader>
        <DialogBody className="space-y-3">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-24 w-full" />
        </DialogBody>
      </>
    );
  }
  if (error || !e) {
    return (
      <>
        <DialogHeader>
          <DialogTitle>Событие недоступно</DialogTitle>
          <DialogDescription>{calErrorText(error)}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Закрыть
          </Button>
        </DialogFooter>
      </>
    );
  }
  return <EventCardView e={e} onClose={onClose} onEdit={onEdit} />;
}

function EventCardView({
  e,
  onClose,
  onEdit,
}: {
  e: CalEvent;
  onClose: () => void;
  onEdit: (draft: EventDraft) => void;
}) {
  const qc = useQueryClient();
  const { tz } = useTaskClock();
  const { confirm, confirmDialog } = useConfirm();
  const [busy, setBusy] = useState<string | null>(null);
  const [scopeFor, setScopeFor] = useState<"edit" | "delete" | null>(null);
  const [callLink, setCallLink] = useState<string | null>(null);
  const attendee = e.my_response !== null;
  const series = !!e.rrule;
  const when = eventWhen(
    {
      start: e.occ_start,
      end: e.occ_end,
      all_day: e.all_day,
      day_from: e.day_from,
      day_to: e.day_to,
    },
    tz,
  );
  // Сколько длится — у события со временем, через полночь видно и так.
  const minutes = Math.round((Date.parse(e.occ_end) - Date.parse(e.occ_start)) / 60_000);
  const duration = !e.all_day && minutes > 0 ? durationLabel(minutes) : null;
  const meeting = eventMeeting(e);
  const counts = e.attendees.reduce<Record<Response, number>>(
    (acc, a) => ({ ...acc, [a.response]: acc[a.response] + 1 }),
    { accepted: 0, declined: 0, maybe: 0, pending: 0 },
  );

  const run = async (key: string, fn: () => Promise<unknown>, errorText = calErrorText) => {
    setBusy(key);
    try {
      await fn();
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setBusy(null);
    }
  };

  // Ссылка на звонок — в буфер, чтобы отправить её и не сотруднику; браузер
  // не дал доступ к буферу — показываем её полем.
  const copyCallLink = async () => {
    const link = meeting?.url
      ? Promise.resolve(meeting.url)
      : joinEventCall({ data: { eventId: e.id } }).then((r) => r.link);
    if (await copyText(link)) toast.success("Ссылка на звонок скопирована");
    else setCallLink(await link);
  };

  const remove = async (scope: "one" | "all" | "single") => {
    if (scope === "single") {
      const ok = await confirm({
        title: `Удалить «${e.title}»?`,
        description:
          e.attendees.length > 1 ? "Участники получат уведомление об отмене." : undefined,
        confirmLabel: "Удалить",
      });
      if (!ok) return;
    }
    await run("delete", async () => {
      await deleteEvent(qc, e.id, scope === "one" ? e.occ_start : null);
      toast.success(scope === "one" ? "Это повторение отменено" : "Удалено");
      onClose();
    });
  };

  return (
    <>
      <DialogHeader>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span
            className="size-2.5 shrink-0 rounded-full"
            style={{ backgroundColor: eventColor(e.color, e.calendar.color) }}
          />
          <span className="truncate">{e.calendar.visible ? e.calendar.name : "Приглашение"}</span>
        </div>
        <DialogTitle className="text-lg leading-snug break-words">{e.title}</DialogTitle>
        <DialogDescription className="text-sm text-foreground">
          {when}
          {duration && (
            <span className="ml-2 text-xs whitespace-nowrap text-muted-foreground">{duration}</span>
          )}
        </DialogDescription>
        {series && (
          <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
            <Repeat className="size-4 shrink-0" />
            {rruleText(e.rrule, e.day_from)}
          </p>
        )}
        {e.series_id && (
          <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
            <Repeat className="size-4 shrink-0" /> Изменённое повторение серии
          </p>
        )}
      </DialogHeader>
      <DialogBody className="space-y-4">
        {e.video && (
          <div className="space-y-3 rounded-md border bg-muted/30 p-3">
            <h3 className="flex items-center gap-2 text-sm font-semibold">
              <CallProviderIcon provider={e.call_provider} />
              {callTitle(e.call_provider)}
            </h3>
            {e.call_provider !== "meet" && !meeting?.url ? (
              <MeetingPending
                provider={e.call_provider}
                meeting={meeting}
                canEdit={e.can_edit}
                busy={busy === "meeting"}
                onRetry={(provider) =>
                  void run("meeting", async () => {
                    const { url } = await CALL_ACCOUNTS[provider].sync(e.id);
                    await qc.invalidateQueries({ queryKey: ["cal", "event"] });
                    if (!url) throw new Error(`cal_${provider}_pending`);
                  })
                }
              />
            ) : (
              /* Кнопки — своей строкой: рядом с подписью они в окно не помещались. */
              <div className="flex flex-col gap-2 sm:flex-row">
                {meeting?.url ? (
                  <Button asChild>
                    <a href={meeting.url} target="_blank" rel="noreferrer">
                      Подключиться
                    </a>
                  </Button>
                ) : (
                  <Button
                    disabled={busy === "call"}
                    onClick={() =>
                      void run("call", async () => {
                        const { link, title } = await joinEventCall({ data: { eventId: e.id } });
                        setEventCall({
                          eventId: e.id,
                          title,
                          link,
                          minimized: false,
                          external: false,
                        });
                        onClose();
                      })
                    }
                  >
                    {busy === "call" && <Loader2 className="size-4 animate-spin" />}
                    Подключиться
                  </Button>
                )}
                <Button
                  variant="outline"
                  disabled={busy === "link"}
                  title="Ссылку можно отправить и тому, кого нет в портале"
                  onClick={() => void run("link", copyCallLink)}
                >
                  {busy === "link" ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    <Copy className="size-4" />
                  )}
                  Скопировать ссылку
                </Button>
              </div>
            )}
            {callLink && (
              <Input
                readOnly
                aria-label="Ссылка на звонок"
                value={callLink}
                onFocus={(ev) => ev.currentTarget.select()}
              />
            )}
          </div>
        )}

        {e.description && <MarkdownDescription text={e.description} />}

        {/* Личное событие без приглашённых — отвечать некому. */}
        {attendee && e.attendees.length > 1 && (
          <section className="space-y-2">
            <h3 className="text-sm font-semibold">Ваш ответ</h3>
            <div className="flex flex-wrap gap-2">
              {(["accepted", "maybe", "declined"] as const).map((r) => (
                <Button
                  key={r}
                  size="sm"
                  variant={e.my_response === r ? "default" : "outline"}
                  disabled={busy === "respond"}
                  onClick={() => void run("respond", () => respondEvent(qc, e.id, r))}
                >
                  {r === "accepted" ? "Приду" : r === "maybe" ? "Возможно" : "Не приду"}
                </Button>
              ))}
            </div>
            {e.rrule && (
              <p className="text-xs text-muted-foreground">Ответ — для всех повторений.</p>
            )}
          </section>
        )}

        {e.attendees.length > 1 && (
          <section className="space-y-2">
            <h3 className="text-sm font-semibold">
              Участники · {e.attendees.length}
              <span className="ml-2 font-normal text-muted-foreground">
                {[
                  counts.accepted && `придут ${counts.accepted}`,
                  counts.maybe && `возможно ${counts.maybe}`,
                  counts.declined && `не придут ${counts.declined}`,
                  counts.pending && `не ответили ${counts.pending}`,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </h3>
            <ul className="space-y-1.5">
              {e.attendees.map((a) => (
                <li key={a.user_id} className="flex items-center gap-2 text-sm">
                  <PersonButton userId={a.user_id} className="flex min-w-0 flex-1 text-left">
                    <PersonLine id={a.user_id} size="xs" />
                  </PersonButton>
                  {a.user_id === e.organizer_id && (
                    <span className="text-xs text-muted-foreground">организатор</span>
                  )}
                  <span
                    className="inline-flex items-center gap-1 text-xs text-muted-foreground"
                    title={RESPONSE_LABEL[a.response]}
                  >
                    {RESPONSE_ICON[a.response]}
                    <span className="max-sm:sr-only">{RESPONSE_LABEL[a.response]}</span>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}
        {e.attendees.length <= 1 && e.organizer_id && (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <span className="shrink-0">Создал(а):</span>
            <PersonButton userId={e.organizer_id} className="flex min-w-0">
              <PersonLine id={e.organizer_id} size="xs" />
            </PersonButton>
          </p>
        )}

        {attendee && (
          <section className="space-y-2">
            <h3 className="text-sm font-semibold">Мне напомнить</h3>
            <ReminderPicker
              value={e.my_reminders ?? []}
              allDay={e.all_day}
              disabled={busy === "reminders"}
              onChange={(v) => void run("reminders", () => saveMyReminders(qc, e.id, v))}
            />
          </section>
        )}
      </DialogBody>
      <DialogFooter className="flex-row flex-wrap gap-2 sm:justify-end">
        {(e.can_edit || e.can_delete) && (
          <div className="flex flex-wrap gap-2 max-sm:w-full max-sm:[&>*]:flex-1">
            {/* Удаляет только организатор (решение владельца 2026-12-25). */}
            {e.can_delete && (
              <Button
                variant="outline"
                disabled={busy === "delete"}
                onClick={() => (series ? setScopeFor("delete") : void remove("single"))}
              >
                <Trash2 className="size-4" /> Удалить
              </Button>
            )}
            {e.can_edit && (
              <Button
                onClick={() =>
                  series ? setScopeFor("edit") : onEdit({ mode: "edit", event: e, scope: "all" })
                }
              >
                <Pencil className="size-4" /> Изменить
              </Button>
            )}
          </div>
        )}
      </DialogFooter>
      <ScopeDialog
        action={scopeFor}
        onClose={() => setScopeFor(null)}
        onPick={(scope) => {
          const action = scopeFor;
          setScopeFor(null);
          if (action === "edit") onEdit({ mode: "edit", event: e, scope });
          else void remove(scope);
        }}
      />
      {confirmDialog}
    </>
  );
}

/** Встречи в Zoom или Телемосте ещё нет: создаётся, не вышло или сервис отключён. */
function MeetingPending({
  provider,
  meeting,
  canEdit,
  busy,
  onRetry,
}: {
  provider: ExternalProvider;
  meeting: EventMeeting | null;
  canEdit: boolean;
  busy: boolean;
  onRetry: (provider: ExternalProvider) => void;
}) {
  const state = meeting?.state ?? "pending";
  const { where } = CALL_ACCOUNTS[provider];
  const label = CALL_PROVIDER_LABEL[provider];
  const text =
    state === "disconnected"
      ? `${label} того, кто создал звонок, отключён — ссылки нет. Подключите ${label} снова или выберите LadyFitPro.`
      : state === "error"
        ? `Встреча в ${where} не создалась — портал попробует ещё раз.`
        : `Встреча в ${where} создаётся, ссылка появится через минуту.`;
  return (
    <div className="space-y-2">
      <p className="text-sm text-muted-foreground">{text}</p>
      {state === "error" && canEdit && meeting?.error && (
        <p className="text-xs break-words text-muted-foreground">{meeting.error}</p>
      )}
      {state !== "disconnected" && (
        <Button variant="outline" size="sm" disabled={busy} onClick={() => onRetry(provider)}>
          {busy && <Loader2 className="size-4 animate-spin" />} Создать сейчас
        </Button>
      )}
    </div>
  );
}

/** «Только это событие» или «Все события серии». */
function ScopeDialog({
  action,
  onClose,
  onPick,
}: {
  action: "edit" | "delete" | null;
  onClose: () => void;
  onPick: (scope: "one" | "all") => void;
}) {
  return (
    <Dialog open={!!action} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex flex-col gap-0 p-0 sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>
            {action === "delete"
              ? "Удалить повторяющееся событие"
              : "Изменить повторяющееся событие"}
          </DialogTitle>
          <DialogDescription>
            Это событие повторяется. Что {action === "delete" ? "удалить" : "изменить"}?
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="grid gap-2">
          <Button variant="outline" onClick={() => onPick("one")}>
            Только это событие
          </Button>
          <Button
            variant={action === "delete" ? "destructive" : "default"}
            onClick={() => onPick("all")}
          >
            Все события серии
          </Button>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
