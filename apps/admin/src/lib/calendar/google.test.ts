import { describe, expect, test } from "bun:test";

import {
  EXPORT_ROWS_LIMIT,
  exportPlan,
  fromGoogleEvent,
  googleEventId,
  googleReminders,
  plainText,
  recurrenceLines,
  toGoogleEvent,
  type ExportEvent,
} from "./google";

const portal = { name: "LadyFitPro", url: "https://portal.example.ru" };
const ID = "0b8f2c4e-1a2b-4c3d-9e8f-001122334455";

function ev(patch: Partial<ExportEvent> = {}): ExportEvent {
  return {
    id: ID,
    title: "Планёрка",
    description: null,
    location: null,
    all_day: false,
    // 10:00–11:00 по Москве.
    starts_at: "2026-12-16T07:00:00Z",
    ends_at: "2026-12-16T08:00:00Z",
    tz: "Europe/Moscow",
    day_from: "2026-12-16",
    day_to: "2026-12-16",
    rrule: null,
    exdates: [],
    video: false,
    reminders: [15],
    off_weekdays: null,
    ...patch,
  };
}

describe("событие портала → Google", () => {
  test("время, ссылка на портал, метка и id", () => {
    const b = toGoogleEvent(ev({ location: "Переговорная" }), portal);
    expect(b.id).toBe("lfp0b8f2c4e1a2b4c3d9e8f001122334455");
    expect(/^[a-v0-9]{5,1024}$/.test(b.id)).toBe(true);
    expect(b.start).toEqual({ dateTime: "2026-12-16T07:00:00.000Z", timeZone: "Europe/Moscow" });
    expect(b.end).toEqual({ dateTime: "2026-12-16T08:00:00.000Z", timeZone: "Europe/Moscow" });
    expect(b.location).toBe("Переговорная");
    expect(b.description).toContain(`https://portal.example.ru/calendar?event=${ID}`);
    expect(b.extendedProperties.private.lfp_event).toBe(ID);
    expect(b.reminders).toEqual({
      useDefault: false,
      overrides: [{ method: "popup", minutes: 15 }],
    });
    expect(b.recurrence).toBeUndefined();
    expect(googleEventId(ID)).toBe(b.id);
  });

  test("цвет события и описание с форматированием", () => {
    const b = toGoogleEvent(
      ev({ color: "tomato", description: "**Повестка**\n- пункт <b>" }),
      portal,
    );
    expect(b.colorId).toBe("11");
    expect(b.description).toContain("<strong>Повестка</strong>");
    expect(b.description).toContain("<li>пункт &lt;b&gt;</li>");
    expect(toGoogleEvent(ev({}), portal).colorId).toBeUndefined();
  });

  test("весь день: даты, конец — следующий день", () => {
    const b = toGoogleEvent(
      ev({ all_day: true, day_from: "2026-12-27", day_to: "2026-12-29" }),
      portal,
    );
    expect(b.start).toEqual({ date: "2026-12-27" });
    expect(b.end).toEqual({ date: "2026-12-30" });
  });

  test("напоминания: только «до начала», не больше пяти", () => {
    expect(
      googleReminders([-540, 0, 15, 15, 60, 1440, 10080, 20160]).map((r) => r.minutes),
    ).toEqual([0, 15, 60, 1440, 10080]);
    expect(googleReminders(null)).toEqual([]);
  });
});

describe("повторы → RRULE", () => {
  test("ежедневно, раз в неделю по дням, до даты", () => {
    expect(recurrenceLines(ev({ rrule: { freq: "daily", interval: 2 } }))).toEqual([
      "RRULE:FREQ=DAILY;INTERVAL=2",
    ]);
    expect(
      recurrenceLines(ev({ rrule: { freq: "weekly", weekdays: [3, 1], until: "2027-01-31" } })),
    ).toEqual([
      // Конец 31.01 по Москве — 20:59:59 UTC.
      "RRULE:FREQ=WEEKLY;BYDAY=MO,WE;WKST=MO;UNTIL=20270131T205959Z",
    ]);
  });

  test("ежемесячно 31-го — последний день коротких месяцев", () => {
    const e = ev({
      starts_at: "2026-12-31T07:00:00Z",
      ends_at: "2026-12-31T08:00:00Z",
      rrule: { freq: "monthly" },
    });
    expect(recurrenceLines(e)).toEqual(["RRULE:FREQ=MONTHLY;BYMONTHDAY=28,29,30,31;BYSETPOS=-1"]);
    expect(recurrenceLines(ev({ rrule: { freq: "monthly", interval: 3 } }))).toEqual([
      "RRULE:FREQ=MONTHLY;INTERVAL=3;BYMONTHDAY=16",
    ]);
    expect(recurrenceLines(ev({ rrule: { freq: "monthly", monthdays: [1, 15, 31] } }))).toEqual([
      "RRULE:FREQ=MONTHLY;BYMONTHDAY=1,15,-1",
    ]);
    expect(recurrenceLines(ev({ rrule: { freq: "yearly" } }))).toEqual(["RRULE:FREQ=YEARLY"]);
  });

  test("отменённые повторения и будние выходные «по рабочим дням»", () => {
    const lines = recurrenceLines(
      ev({
        rrule: { freq: "workdays" },
        exdates: ["2026-12-18T07:00:00Z"],
        off_weekdays: ["2026-12-31", "2027-01-01"],
      }),
    );
    expect(lines).toEqual([
      "RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR",
      "EXDATE;TZID=Europe/Moscow:20261218T100000,20261231T100000,20270101T100000",
    ]);
    const allDay = recurrenceLines(
      ev({
        all_day: true,
        rrule: { freq: "daily", until: "2026-12-31" },
        exdates: ["2026-12-19T21:00:00Z"],
      }),
    );
    expect(allDay).toEqual(["RRULE:FREQ=DAILY;UNTIL=20261231", "EXDATE;VALUE=DATE:20261220"]);
  });
});

describe("план выгрузки", () => {
  const hash = (s: string) => String(s.length) + s.slice(-40);

  test("новое, изменённое, без изменений, ушедшее, смена календаря", () => {
    const a = ev({ id: "00000000-0000-4000-8000-00000000000a" });
    const b = ev({ id: "00000000-0000-4000-8000-00000000000b", title: "Зал" });
    const c = ev({ id: "00000000-0000-4000-8000-00000000000c" });
    const same = hash(JSON.stringify(["cal1", toGoogleEvent(b, portal)]));
    const ops = exportPlan(
      {
        events: [a, b, c],
        links: [
          { event_id: b.id, gcal_id: "cal1", gevent_id: "gb", hash: same },
          { event_id: c.id, gcal_id: "cal1", gevent_id: "gc", hash: "старый" },
          { event_id: "gone", gcal_id: "cal1", gevent_id: "gx", hash: "x" },
        ],
      },
      "cal1",
      portal,
      hash,
    );
    expect(ops.map((o) => [o.kind, o.eventId])).toEqual([
      ["delete", "gone"],
      ["insert", a.id],
      ["update", c.id],
    ]);

    // Сменили «куда» — удалить там, создать здесь.
    const moved = exportPlan(
      { events: [b], links: [{ event_id: b.id, gcal_id: "cal1", gevent_id: "gb", hash: same }] },
      "primary",
      portal,
      hash,
    );
    expect(moved.map((o) => [o.kind, o.gcalId])).toEqual([
      ["delete", "cal1"],
      ["insert", "primary"],
    ]);
  });

  test("выгрузка выключена — убрать всё; список обрезан — ничего не удалять", () => {
    const off = exportPlan(
      { events: [], links: [{ event_id: "x", gcal_id: "cal1", gevent_id: "gx", hash: "h" }] },
      null,
      portal,
      (s) => s,
    );
    expect(off.map((o) => o.kind)).toEqual(["delete"]);

    const many = Array.from({ length: EXPORT_ROWS_LIMIT }, (_, i) =>
      ev({ id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}` }),
    );
    const cut = exportPlan(
      { events: many, links: [{ event_id: "x", gcal_id: "cal1", gevent_id: "gx", hash: "h" }] },
      "cal1",
      portal,
      (s) => s,
    );
    expect(cut.some((o) => o.kind === "delete")).toBe(false);
  });
});

describe("событие Google → портал", () => {
  test("обычное и на весь день", () => {
    expect(
      fromGoogleEvent({
        id: "abc",
        summary: " Стоматолог ",
        location: "ул. Ленина, 1",
        start: { dateTime: "2026-12-16T10:00:00+03:00" },
        end: { dateTime: "2026-12-16T11:00:00+03:00" },
        htmlLink: "https://www.google.com/calendar/event?eid=1",
        hangoutLink: "https://meet.google.com/xyz",
      }),
    ).toMatchObject({
      id: "abc",
      title: "Стоматолог",
      all_day: false,
      start: "2026-12-16T07:00:00.000Z",
      end: "2026-12-16T08:00:00.000Z",
      meet_link: "https://meet.google.com/xyz",
    });
    expect(
      fromGoogleEvent({ id: "d", start: { date: "2026-12-30" }, end: { date: "2027-01-02" } }),
    ).toMatchObject({
      all_day: true,
      day_from: "2026-12-30",
      day_to: "2027-01-01",
      title: "(без названия)",
    });
  });

  test("не загружаем: отменённое, своё выгруженное, отклонённое, место работы", () => {
    const base = {
      start: { dateTime: "2026-12-16T10:00:00Z" },
      end: { dateTime: "2026-12-16T11:00:00Z" },
    };
    expect(fromGoogleEvent({ ...base, id: "a", status: "cancelled" })).toBeNull();
    expect(fromGoogleEvent({ ...base, id: googleEventId(ID) })).toBeNull();
    expect(
      fromGoogleEvent({ ...base, id: "b", extendedProperties: { private: { lfp_event: ID } } }),
    ).toBeNull();
    expect(
      fromGoogleEvent({
        ...base,
        id: "c",
        attendees: [{ self: true, responseStatus: "declined" }],
      }),
    ).toBeNull();
    expect(fromGoogleEvent({ ...base, id: "d", eventType: "workingLocation" })).toBeNull();
  });

  test("описание без HTML", () => {
    expect(plainText("Привет<br>мир &amp; <b>всё</b>")).toBe("Привет\nмир & всё");
    expect(plainText("")).toBeNull();
  });
});
