/**
 * «Календарь» (TASKS_CHATS_PLAN.md, этап 2, раздел 4 брифа): личный и общие
 * календари, встречи с приглашениями, повторы, напоминания, видеовстреча в
 * чате события. Поверх событий — слои: сроки моих задач, дни рождения и
 * отсутствия коллег. Схема — db/migrations/2026-11-08_zzzzzzzzzzz_calendar.sql.
 *
 * Адрес: `?event=<id>&at=<повторение>` — карточка события (ссылка из
 * уведомления), `?settings=<id|new>` — настройки календаря, `?invites=1` —
 * «Ждут ответа».
 */
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { DateSelectArg, EventChangeArg, EventClickArg, EventInput } from "@fullcalendar/core";
import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { toast } from "sonner";

import { AdminShell } from "@/components/admin-shell";
import { CalendarDialog } from "@/components/calendar/calendar-dialog";
import type { GridApi } from "@/components/calendar/calendar-grid";
import { EventCardDialog } from "@/components/calendar/event-card";
import { EventFormDialog, type EventDraft } from "@/components/calendar/event-form";
import { GoogleEventDialog } from "@/components/calendar/google-event-card";
import { InvitesDialog } from "@/components/calendar/invites-dialog";
import { CalendarTasksPanel } from "@/components/calendar/tasks-panel";
import { useCalendarTasks } from "@/components/calendar/use-calendar-tasks";
import { PersonCardDialog } from "@/components/people/person-card";
import { TableToolbar } from "@/components/table-toolbar";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Skeleton } from "@/components/ui/skeleton";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { useIsMobile } from "@/hooks/use-mobile";
import { useWide } from "@/hooks/use-wide";
import {
  calendarsQuery,
  googleAccountQuery,
  saveEvent,
  useCalendarEvents,
  useGoogleEvents,
  useCalendarOverlays,
  useCalendarPrefs,
} from "@/lib/calendar/data";
import {
  calErrorText,
  eventColor,
  fromWallClock,
  textOnColor,
  wallClock,
  wallDay,
} from "@/lib/calendar/logic";
import {
  googleColor,
  googlePrefKey,
  type GoogleCalendarInfo,
  type GoogleOccurrence,
} from "@/lib/calendar/google";
import type { CalOccurrence, CalOverlays, CalView } from "@/lib/calendar/types";
import { usePeople } from "@/lib/chats/people";
import { canOpenSection } from "@/lib/nav-sections";
import { ABSENCE_KIND_LABEL, type AbsenceKind } from "@/lib/people-calendar";
import { addDays, localDay, localTime, zoned } from "@/lib/tasks/logic";
import { useTaskClock } from "@/lib/tasks/data";
import { Link } from "@tanstack/react-router";

import { useConfirm } from "@/components/confirm-dialog";
import { openTaskWindow } from "@/lib/tasks/task-window";
import { InfoNote } from "@/components/ui/form-field";

const CalendarGrid = lazy(() => import("@/components/calendar/calendar-grid"));

export type CalendarSearch = {
  event?: string;
  at?: string;
  settings?: string;
  invites?: boolean;
};

const VIEWS: { value: CalView; label: string; short: string }[] = [
  { value: "timeGridDay", label: "День", short: "День" },
  { value: "timeGrid3Day", label: "3 дня", short: "3 дн." },
  { value: "timeGridWeek", label: "Неделя", short: "Нед." },
  { value: "dayGridMonth", label: "Месяц", short: "Мес." },
  { value: "listWeek", label: "Список", short: "Список" },
];
const VIEW_KEY = "calendar_view";

function readView(mobile: boolean): CalView {
  try {
    const v = window.localStorage.getItem(VIEW_KEY) as CalView | null;
    if (v && VIEWS.some((x) => x.value === v)) return v;
  } catch {
    // нет хранилища — вид по умолчанию
  }
  return mobile ? "listWeek" : "timeGridWeek";
}

export function CalendarPage({
  search,
  setSearch,
}: {
  search: CalendarSearch;
  setSearch: (patch: Partial<CalendarSearch>) => void;
}) {
  const qc = useQueryClient();
  const { tz } = useTaskClock();
  const mobile = useIsMobile();
  const { name } = usePeople();
  const { data: calendars } = useQuery(calendarsQuery);
  const prefs = useCalendarPrefs();
  const [mounted, setMounted] = useState(false);
  const [view, setView] = useState<CalView>("timeGridWeek");
  const [range, setRange] = useState<{
    from: string;
    to: string;
    title: string;
    day: string;
    dayEnd: string;
  } | null>(null);
  const { confirm, confirmDialog } = useConfirm();
  const [draft, setDraft] = useState<EventDraft | null>(null);
  const [person, setPerson] = useState<string | null>(null);
  const api = useRef<GridApi | null>(null);
  // Задачи справа от сетки: рядом с ней они помещаются с lg.
  const wide = useWide();
  const showTasks = canOpenSection(useAdminAccess(), "tasks") && wide && mounted;
  const tasks = useCalendarTasks(showTasks, () => prefs.showLayer("tasks"));
  const [dragSource, setDragSource] = useState<HTMLElement | null>(null);

  useEffect(() => {
    setView(readView(window.matchMedia("(max-width: 767px)").matches));
    setMounted(true);
  }, []);

  const changeView = (v: CalView) => {
    setView(v);
    try {
      window.localStorage.setItem(VIEW_KEY, v);
    } catch {
      // не страшно
    }
  };

  const visibleIds = useMemo(
    () => (calendars ?? []).filter((c) => !prefs.hidden.includes(c.id)).map((c) => c.id),
    [calendars, prefs.hidden],
  );
  const { data: occurrences = [] } = useCalendarEvents(
    range?.from ?? null,
    range?.to ?? null,
    visibleIds,
    calendars !== undefined,
  );
  const anyLayer = prefs.layers.tasks || prefs.layers.birthdays || prefs.layers.absences;
  const { data: overlays } = useCalendarOverlays(range?.from ?? null, range?.to ?? null, anyLayer);
  // События подключённого Google Календаря (только чтение, «Интеграция»).
  const { data: google } = useQuery(googleAccountQuery);
  const { data: googleEvents = [] } = useGoogleEvents(
    range?.from ?? null,
    range?.to ?? null,
    !!google?.import_enabled,
  );
  const [googleOpen, setGoogleOpen] = useState<GoogleOccurrence | null>(null);

  const events = useMemo<EventInput[]>(
    () => [
      // Событие скрытого календаря не показываем и «приглашением» в личном
      // (организатор — тоже участник, база отдала бы его цветом личного).
      ...occurrences
        .filter((o) => !prefs.hidden.includes(o.calendar_id))
        .map((o) => toInput(o, tz)),
      ...overlayInputs(overlays, prefs.layers, tz, name),
      ...googleInputs(googleEvents, google?.google_calendars ?? [], prefs.hidden, tz),
    ],
    [occurrences, overlays, prefs.hidden, prefs.layers, tz, name, googleEvents, google],
  );

  const onRange = (r: { start: Date; end: Date; title: string; day: string; dayEnd: string }) => {
    // Запас в день по краям: события «весь день» в других поясах.
    const from = fromWallClock(r.start, tz);
    const to = fromWallClock(r.end, tz);
    from.setUTCDate(from.getUTCDate() - 1);
    to.setUTCDate(to.getUTCDate() + 1);
    setRange({
      from: from.toISOString(),
      to: to.toISOString(),
      title: r.title,
      day: r.day,
      dayEnd: r.dayEnd,
    });
  };

  const onSelect = (arg: DateSelectArg) => {
    const startDay = wallDay(arg.start);
    if (arg.allDay) {
      const endDay = addDays(wallDay(arg.end), -1);
      setDraft({
        mode: "new",
        pick:
          endDay > startDay
            ? { day: startDay, endDay, allDay: true }
            : // Нажатие на день месяца — встреча в этот день, а не «весь день».
              { day: startDay, time: "10:00" },
      });
      return;
    }
    const s = arg.start.toISOString();
    const e = arg.end.toISOString();
    setDraft({
      mode: "new",
      pick: {
        day: s.slice(0, 10),
        time: s.slice(11, 16),
        endDay: e.slice(0, 10),
        endTime: e.slice(11, 16),
      },
    });
  };

  const onEventClick = (arg: EventClickArg) => {
    arg.jsEvent.preventDefault();
    const p = arg.event.extendedProps as Extended;
    if (p.kind === "event") setSearch({ event: p.eventId, at: p.recurring ? p.occ : undefined });
    else if (p.kind === "task") openTaskWindow({ number: p.number });
    else if (p.kind === "person") setPerson(p.userId);
    else if (p.kind === "google") setGoogleOpen(p.event);
  };

  const onEventChange = async (arg: EventChangeArg) => {
    const p = arg.event.extendedProps as Extended;
    if (p.kind !== "event" || !arg.event.start) {
      arg.revert();
      return;
    }
    // Встреча с участниками: перенос уйдёт им уведомлением — сначала спросить.
    if (
      p.attendees > 1 &&
      !(await confirm({
        title: `Перенести «${arg.event.title}»?`,
        description: "Участники получат уведомление о новом времени.",
        confirmLabel: "Перенести",
        destructive: false,
      }))
    ) {
      arg.revert();
      return;
    }
    const allDay = arg.event.allDay;
    const start = arg.event.start;
    let end = arg.event.end;
    let startsAt: Date;
    let endsAt: Date;
    if (allDay) {
      startsAt = zoned(wallDay(start), "00:00", tz);
      endsAt = zoned(end ? wallDay(end) : addDays(wallDay(start), 1), "00:00", tz);
    } else {
      // Из «весь день» в часы — час по умолчанию.
      if (!end) end = new Date(start.getTime() + 60 * 60_000);
      startsAt = fromWallClock(start, tz);
      endsAt = fromWallClock(end, tz);
    }
    void saveEvent(qc, p.eventId, {
      all_day: allDay,
      starts_at: startsAt.toISOString(),
      ends_at: endsAt.toISOString(),
    })
      .then(() => toast.success("Перенесено"))
      .catch((e) => {
        arg.revert();
        toast.error(calErrorText(e));
      });
  };

  const today = localDay(new Date(), tz);

  return (
    <AdminShell
      title="Календарь"
      actions={
        <Button
          onClick={() =>
            // Открыт другой период — событие в его первый день, а не сегодня.
            setDraft(
              range && (today < range.day || today >= range.dayEnd)
                ? { mode: "new", pick: { day: range.day, time: "10:00" } }
                : { mode: "new" },
            )
          }
        >
          <Plus className="size-4" /> Новое событие
        </Button>
      }
    >
      {/* Высота — до кнопок в правом нижнем углу: они не закрывают сетку. На
          телефоне кнопки — одной строкой над нижней панелью и полосой раздела
          (FLOATING_STACK_CLASS): шапка и отступ 4,25rem, строка кнопок с
          отступами 4,75rem. */}
      <div className="cal-page flex h-[calc(100dvh-8rem-var(--preview-stripe-h,0px))] min-h-[28rem] flex-col gap-3 max-md:h-[calc(var(--app-height,100dvh)-9rem-var(--mobile-tabbar-h,0px)-var(--preview-stripe-h,0px))] max-md:min-h-[20rem]">
        {/* Период и вид — на белой плашке, как фильтры во всех разделах; на
            телефоне закреплена под шапкой. */}
        <TableToolbar sticky>
          <div className="toolbar-full flex min-w-0 flex-1 items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => api.current?.today()}>
              Сегодня
            </Button>
            <div className="flex shrink-0 items-center">
              <Button
                variant="ghost"
                size="icon"
                className="size-9"
                aria-label="Назад"
                onClick={() => api.current?.prev()}
              >
                <ChevronLeft className="size-5" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="size-9"
                aria-label="Вперёд"
                onClick={() => api.current?.next()}
              >
                <ChevronRight className="size-5" />
              </Button>
            </div>
            <h2 className="min-w-0 flex-1 truncate text-base font-semibold first-letter:uppercase sm:text-lg">
              {range?.title ?? ""}
            </h2>
          </div>
          <SegmentedControl
            aria-label="Вид"
            value={view}
            onChange={changeView}
            options={VIEWS.map((v) => ({ value: v.value, label: mobile ? v.short : v.label }))}
          />
        </TableToolbar>
        <div className="flex min-h-0 flex-1 gap-3">
          <div className="cal-grid min-h-0 min-w-0 flex-1 overflow-hidden rounded-lg border bg-background">
            {/* Сетку не держим до списка календарей: её код и период нужны
              раньше — события запрашиваются, как только пришёл список. */}
            {mounted ? (
              <Suspense fallback={<GridSkeleton />}>
                <CalendarGrid
                  key={tz}
                  view={view}
                  tz={tz}
                  events={events}
                  apiRef={api}
                  onRange={onRange}
                  onSelect={onSelect}
                  onEventClick={onEventClick}
                  onEventChange={(arg) => void onEventChange(arg)}
                  dragSource={dragSource}
                  onTaskDrop={tasks.onDrop}
                />
              </Suspense>
            ) : (
              <GridSkeleton />
            )}
          </div>
          {showTasks && (
            <CalendarTasksPanel
              tasks={tasks}
              canDrop={view !== "listWeek"}
              dragRef={setDragSource}
            />
          )}
        </div>
        {/* Пояснение — слева от плавающих кнопок, строкой их высоты (две
            кнопки, 6,25rem): сетка доходит до них. */}
        <div className="mr-56 flex min-h-[6.25rem] items-center max-md:hidden">
          <InfoNote variant="help">
            Выделите время на сетке — новое событие; перетащите своё событие — перенести.
            {showTasks &&
              " Задачу из списка справа перетащите на сетку — это станет её сроком."}{" "}
            Время — по вашему часовому поясу ({tz}), сегодня {today.split("-").reverse().join(".")}.{" "}
            <Link to="/notifications/settings" className="underline underline-offset-2">
              Сменить пояс
            </Link>
          </InfoNote>
        </div>
      </div>

      <EventFormDialog
        draft={draft}
        onClose={() => setDraft(null)}
        onSaved={(_id, calendarId) => {
          // Событие в скрытом календаре — показать календарь.
          if (calendarId) prefs.showCalendar(calendarId);
        }}
      />
      <EventCardDialog
        target={search.event ? { id: search.event, occ: search.at ?? null } : null}
        onClose={() => setSearch({ event: undefined, at: undefined })}
        onEdit={(d) => {
          setSearch({ event: undefined, at: undefined });
          setDraft(d);
        }}
      />
      <CalendarDialog
        target={search.settings ?? null}
        onClose={() => setSearch({ settings: undefined })}
        onCreated={(id) => prefs.showCalendar(id)}
      />
      <InvitesDialog
        open={!!search.invites}
        onClose={() => setSearch({ invites: undefined })}
        onOpen={(id) => setSearch({ invites: undefined, event: id })}
      />
      <PersonCardDialog userId={person} onClose={() => setPerson(null)} />
      <GoogleEventDialog
        event={googleOpen}
        calendar={google?.google_calendars.find((c) => c.id === googleOpen?.gcal_id) ?? null}
        onClose={() => setGoogleOpen(null)}
      />
      {tasks.dialog}
      {confirmDialog}
    </AdminShell>
  );
}

type Extended =
  | { kind: "event"; eventId: string; occ: string; recurring: boolean; attendees: number }
  | { kind: "task"; number: number }
  | { kind: "person"; userId: string }
  | { kind: "google"; event: GoogleOccurrence };

function toInput(o: CalOccurrence, tz: string): EventInput {
  const color = eventColor(o.event_color, o.color);
  const pending = o.my_response === "pending";
  return {
    id: `${o.id}|${o.occ}`,
    title: o.title,
    start: o.all_day ? o.day_from : wallClock(o.start, tz),
    end: o.all_day ? addDays(o.day_to, 1) : wallClock(o.end, tz),
    allDay: o.all_day,
    backgroundColor: pending ? "transparent" : color,
    borderColor: color,
    textColor: pending ? color : textOnColor(color),
    classNames: [
      pending ? "cal-ev-pending" : "",
      o.my_response === "maybe" ? "cal-ev-maybe" : "",
    ].filter(Boolean),
    editable: o.can_edit && !o.recurring,
    extendedProps: {
      kind: "event",
      eventId: o.id,
      occ: o.occ,
      recurring: o.recurring,
      attendees: o.attendees,
    } satisfies Extended,
  };
}

function overlayInputs(
  o: CalOverlays | undefined,
  layers: { tasks: boolean; birthdays: boolean; absences: boolean },
  tz: string,
  name: (id: string) => string,
): EventInput[] {
  if (!o) return [];
  const out: EventInput[] = [];
  if (layers.tasks) {
    for (const t of o.tasks) {
      const d = new Date(t.deadline);
      const day = localDay(d, tz);
      const time = localTime(d, tz);
      // Срок — на своём часе сетки (плашка в полчаса); у самого конца дня
      // плашка не поместилась бы — такой срок в строке «Весь день» со временем.
      const timed = time <= "23:30";
      out.push({
        id: `task|${t.number}`,
        title: timed ? `Срок: ${t.title}` : `${time} · ${t.title}`,
        start: timed ? `${day}T${time}:00` : day,
        end: timed ? halfHourLater(day, time) : undefined,
        allDay: !timed,
        editable: false,
        classNames: ["cal-ev-task", t.urgent ? "cal-ev-urgent" : ""].filter(Boolean),
        extendedProps: { kind: "task", number: t.number } satisfies Extended,
      });
    }
  }
  if (layers.birthdays) {
    for (const b of o.birthdays) {
      out.push({
        id: `bd|${b.user_id}|${b.day}`,
        title: `День рождения: ${name(b.user_id)}`,
        start: b.day,
        allDay: true,
        editable: false,
        classNames: ["cal-ev-birthday"],
        extendedProps: { kind: "person", userId: b.user_id } satisfies Extended,
      });
    }
  }
  if (layers.absences) {
    for (const a of o.absences) {
      out.push({
        id: `abs|${a.user_id}|${a.starts_on}`,
        title: `${name(a.user_id)} — ${(ABSENCE_KIND_LABEL[a.kind as AbsenceKind] ?? "нет на месте").toLowerCase()}`,
        start: a.starts_on,
        end: addDays(a.ends_on, 1),
        allDay: true,
        editable: false,
        classNames: ["cal-ev-absence"],
        extendedProps: { kind: "person", userId: a.user_id } satisfies Extended,
      });
    }
  }
  return out;
}

/** События Google: цветом своего календаря Google, без переноса мышью. */
function googleInputs(
  list: GoogleOccurrence[],
  calendars: GoogleCalendarInfo[],
  hidden: string[],
  tz: string,
): EventInput[] {
  const colors = new Map(calendars.map((c) => [c.id, googleColor(c.color)]));
  return list
    .filter((g) => !hidden.includes(googlePrefKey(g.gcal_id)))
    .map((g) => {
      const color = colors.get(g.gcal_id) ?? googleColor(null);
      const allDay = g.all_day && !!g.day_from;
      return {
        id: `google|${g.gcal_id}|${g.id}`,
        title: g.title,
        start: allDay ? g.day_from! : wallClock(g.start, tz),
        end: allDay ? addDays(g.day_to ?? g.day_from!, 1) : wallClock(g.end, tz),
        allDay,
        editable: false,
        backgroundColor: color,
        borderColor: color,
        textColor: "#fff",
        classNames: ["cal-ev-google"],
        extendedProps: { kind: "google", event: g } satisfies Extended,
      };
    });
}

/** «2026-12-09», «18:00» → «2026-12-09T18:30:00» (стенное время сетки). */
function halfHourLater(day: string, time: string): string {
  const [h, m] = time.split(":").map(Number);
  const total = h * 60 + m + 30;
  if (total >= 24 * 60) return `${addDays(day, 1)}T00:00:00`;
  return `${day}T${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}:00`;
}

function GridSkeleton() {
  return (
    <div className="flex h-full flex-col gap-2 p-3">
      <div className="grid grid-cols-7 gap-2">
        {Array.from({ length: 7 }, (_, i) => (
          <Skeleton key={i} className="h-5" />
        ))}
      </div>
      <Skeleton className="min-h-0 flex-1" />
    </div>
  );
}
