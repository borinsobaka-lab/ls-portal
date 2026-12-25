/**
 * Сетка календаря — FullCalendar (MIT, свободные плагины: день, 3 дня и
 * неделя по часам, месяц, список). Отдельный чанк: грузится только с «Календарём».
 *
 * Время: FullCalendar работает в `timeZone: "UTC"`, а события ему отдаются
 * «стенным» временем пояса человека (`wallClock`) — так сетка показывает его
 * пояс из настроек портала, даже если у компьютера другой. Обратно (выбор
 * промежутка, перетаскивание) — `fromWallClock`.
 */
import { useEffect, useRef } from "react";
import FullCalendar from "@fullcalendar/react";
import type {
  DateSelectArg,
  EventChangeArg,
  EventClickArg,
  EventContentArg,
  EventInput,
} from "@fullcalendar/core";
import ruLocale from "@fullcalendar/core/locales/ru";
import dayGridPlugin from "@fullcalendar/daygrid";
import interactionPlugin, { Draggable } from "@fullcalendar/interaction";
import listPlugin from "@fullcalendar/list";
import timeGridPlugin from "@fullcalendar/timegrid";

import { wallClock } from "@/lib/calendar/logic";
import type { CalView } from "@/lib/calendar/types";

const LIST_DAY = new Intl.DateTimeFormat("ru-RU", {
  weekday: "long",
  day: "numeric",
  month: "long",
  timeZone: "UTC",
});
const WEEKDAY = new Intl.DateTimeFormat("ru-RU", { weekday: "short", timeZone: "UTC" });

/** «10:00–11:00»; у события без длительности — «10:00». */
const timeRange = (text: string) => text.replace(/\s+-\s+/, "–");

/**
 * Плашка события: сначала название, под ним время — мельче и тоньше (решение
 * владельца 2026-12-25). Не помещаются две строки — только название: решает
 * сама плашка по своей высоте (styles.css, `.cal-ev-body`).
 */
function eventContent(arg: EventContentArg) {
  const time = timeRange(arg.timeText);
  if (arg.event.allDay || !time || arg.view.type.startsWith("list")) return true;
  if (arg.view.type.startsWith("dayGrid")) {
    return (
      <>
        <div className="fc-daygrid-event-dot" style={{ borderColor: arg.borderColor }} />
        <div className="fc-event-title">{arg.event.title}</div>
        <div className="fc-event-time">{time}</div>
      </>
    );
  }
  return (
    <div className="cal-ev-body">
      <div className="fc-event-title">{arg.event.title || time}</div>
      {arg.event.title && <div className="fc-event-time">{time}</div>}
    </div>
  );
}

export type GridApi = { prev: () => void; next: () => void; today: () => void };

export default function CalendarGrid({
  view,
  tz,
  events,
  onRange,
  onSelect,
  onEventClick,
  onEventChange,
  dragSource,
  onTaskDrop,
  apiRef,
}: {
  view: CalView;
  tz: string;
  events: EventInput[];
  onRange: (r: { start: Date; end: Date; day: string; dayEnd: string }) => void;
  onSelect: (arg: DateSelectArg) => void;
  onEventClick: (arg: EventClickArg) => void;
  onEventChange: (arg: EventChangeArg) => void;
  /** Список задач справа: строки `data-cal-task` тащатся на сетку. */
  dragSource: HTMLElement | null;
  /** Задачу положили на сетку: `wall` — стенное время в полях UTC. */
  onTaskDrop: (number: number, wall: Date, allDay: boolean) => void;
  apiRef: { current: GridApi | null };
}) {
  const ref = useRef<FullCalendar>(null);

  useEffect(() => {
    const api = ref.current?.getApi();
    if (!api) return;
    if (api.view.type !== view) api.changeView(view);
  }, [view]);

  useEffect(() => {
    apiRef.current = {
      prev: () => ref.current?.getApi().prev(),
      next: () => ref.current?.getApi().next(),
      today: () => ref.current?.getApi().today(),
    };
    return () => {
      apiRef.current = null;
    };
  }, [apiRef]);

  useEffect(() => {
    if (!dragSource) return;
    const drag = new Draggable(dragSource, {
      itemSelector: "[data-cal-task]",
      longPressDelay: 400,
      // create: false — плашку срока рисует слой «Сроки моих задач», не сетка сама.
      eventData: (el) => ({
        title: el.dataset.title ?? "",
        duration: "00:30",
        create: false,
        classNames: ["cal-ev-task"],
      }),
    });
    return () => drag.destroy();
  }, [dragSource]);

  // Панель задач свернули или развернули — ширина сетки другая.
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!box.current) return;
    const ro = new ResizeObserver(() => ref.current?.getApi().updateSize());
    ro.observe(box.current);
    return () => ro.disconnect();
  }, []);

  return (
    <div ref={box} className="h-full">
      <FullCalendar
        ref={ref}
        plugins={[dayGridPlugin, timeGridPlugin, listPlugin, interactionPlugin]}
        locale={ruLocale}
        timeZone="UTC"
        now={() => wallClock(new Date(), tz)}
        initialView={view}
        views={{ timeGrid3Day: { type: "timeGrid", duration: { days: 3 } } }}
        headerToolbar={false}
        height="100%"
        firstDay={1}
        nowIndicator
        // Текущее время — плашкой в столбце часов, напротив красной линии.
        nowIndicatorContent={(arg) =>
          arg.isAxis ? (
            <span className="cal-now-time">{arg.date.toISOString().slice(11, 16)}</span>
          ) : null
        }
        scrollTime="08:00:00"
        allDayText="Весь день"
        // Сегодня в «3 днях» и «Неделе» — число в кружке, как в «Месяце»; в
        // «Дне» день один, отмечать нечего (решение владельца 2026-12-24).
        dayHeaderContent={(arg) => {
          // «Список»: в шапке раздела теперь только месяц — число пишем здесь.
          if (arg.view.type.startsWith("list")) return LIST_DAY.format(arg.date);
          if (!arg.view.type.startsWith("timeGrid")) return arg.text;
          const day = arg.date.getUTCDate();
          const mark = arg.isToday && arg.view.type !== "timeGridDay";
          return (
            <span className="inline-flex items-center gap-1 max-md:flex-col max-md:gap-0">
              {WEEKDAY.format(arg.date)}
              <span className={mark ? "cal-today-mark" : undefined}>{day}</span>
            </span>
          );
        }}
        dayMaxEvents
        slotEventOverlap={false}
        selectable
        selectMirror
        selectLongPressDelay={400}
        eventLongPressDelay={400}
        eventTimeFormat={{ hour: "2-digit", minute: "2-digit", hour12: false }}
        slotLabelFormat={{ hour: "2-digit", minute: "2-digit", hour12: false }}
        noEventsText="Событий нет"
        events={events}
        eventContent={eventContent}
        // Длинное название обрезается, времени на узкой плашке нет — всё в подсказке.
        eventDidMount={(arg) => {
          arg.el.title = [arg.event.title, timeRange(arg.timeText)].filter(Boolean).join("\n");
        }}
        datesSet={(arg) =>
          onRange({
            start: arg.start,
            end: arg.end,
            day: arg.view.currentStart.toISOString().slice(0, 10),
            dayEnd: arg.view.currentEnd.toISOString().slice(0, 10),
          })
        }
        select={(arg) => {
          onSelect(arg);
          ref.current?.getApi().unselect();
        }}
        eventClick={onEventClick}
        eventChange={onEventChange}
        droppable
        drop={(arg) => {
          const number = Number(arg.draggedEl.dataset.calTask);
          if (number) onTaskDrop(number, arg.date, arg.allDay);
        }}
      />
    </div>
  );
}
