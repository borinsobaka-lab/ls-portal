import { describe, expect, test } from "bun:test";

import {
  calColor,
  calErrorText,
  dropDeadline,
  durationLabel,
  durationOptions,
  eventColor,
  eventColorOf,
  eventWhen,
  formPayload,
  formProblem,
  formWhenText,
  fromWallClock,
  newEventForm,
  reminderLabel,
  rruleText,
  wallClock,
  type EventForm,
  rangeTitle,
} from "./logic";
import { calendarSearch } from "./search";

const TZ = "Europe/Moscow";

describe("срок перетащенной задачи", () => {
  const now = new Date("2026-12-23T12:00:00Z"); // 15:00 в Москве
  const drop = (wall: string, allDay: boolean, at = now) =>
    dropDeadline(new Date(`${wall}Z`), allDay, TZ, "18:00", at)?.toISOString() ?? null;

  test("на часы — ровно это время", () => {
    expect(drop("2026-12-23T16:30:00", false)).toBe("2026-12-23T13:30:00.000Z");
    expect(drop("2026-12-23T14:30:00", false)).toBeNull();
  });
  test("на день — конец рабочего дня, сегодня после него — 23:59", () => {
    expect(drop("2026-12-25T00:00:00", true)).toBe("2026-12-25T15:00:00.000Z");
    expect(drop("2026-12-23T00:00:00", true, new Date("2026-12-23T16:00:00Z"))).toBe(
      "2026-12-23T20:59:00.000Z",
    );
    expect(drop("2026-12-22T00:00:00", true)).toBeNull();
  });
});

describe("время в поясе для сетки", () => {
  test("стенное время и обратно", () => {
    expect(wallClock("2026-11-10T07:00:00Z", TZ)).toBe("2026-11-10T10:00:00");
    expect(wallClock("2026-11-10T07:00:00Z", "Asia/Novosibirsk")).toBe("2026-11-10T14:00:00");
    const fc = new Date("2026-11-10T10:00:00Z"); // FullCalendar в UTC: «10:00» сетки
    expect(fromWallClock(fc, TZ).toISOString()).toBe("2026-11-10T07:00:00.000Z");
  });

  test("когда: день, весь день, через полночь", () => {
    expect(
      eventWhen(
        {
          start: "2026-11-10T07:00:00Z",
          end: "2026-11-10T08:00:00Z",
          all_day: false,
          day_from: "",
          day_to: "",
        },
        TZ,
      ),
    ).toBe("Вторник, 10 ноября · 10:00–11:00");
    expect(
      eventWhen(
        { start: "", end: "", all_day: true, day_from: "2026-11-27", day_to: "2026-11-29" },
        TZ,
      ),
    ).toBe("27 ноября – 29 ноября, весь день");
    expect(
      eventWhen(
        { start: "", end: "", all_day: true, day_from: "2026-11-27", day_to: "2026-11-27" },
        TZ,
      ),
    ).toBe("Пятница, 27 ноября, весь день");
    expect(
      eventWhen(
        {
          start: "2026-11-10T19:00:00Z",
          end: "2026-11-10T23:00:00Z",
          all_day: false,
          day_from: "",
          day_to: "",
        },
        TZ,
      ),
    ).toBe("10 ноября, 22:00 – 11 ноября, 02:00");
  });
});

describe("повторы и напоминания", () => {
  test("подписи повторов", () => {
    expect(rruleText({ freq: "daily" })).toBe("Каждый день");
    expect(rruleText({ freq: "workdays" })).toBe("По рабочим дням");
    expect(rruleText({ freq: "weekly", weekdays: [3, 1] })).toBe("Каждую неделю: пн, ср");
    expect(rruleText({ freq: "weekly", interval: 2, weekdays: [5] })).toBe("Каждые 2 недели: пт");
    expect(rruleText({ freq: "daily", interval: 21 })).toBe("Каждый 21 день");
    expect(rruleText({ freq: "monthly" }, "2026-01-31")).toBe("Каждый месяц, 31-го числа");
    expect(rruleText({ freq: "yearly", until: "2030-01-01" }, "2026-03-08")).toBe(
      "Каждый год, 8 марта до 1 января",
    );
    expect(rruleText({ freq: "monthly", monthdays: [31, 1, 15] }, "2026-01-05")).toBe(
      "Каждый месяц, 1, 15, 31-го числа",
    );
    expect(rruleText(null)).toBe("");
  });

  test("подписи напоминаний", () => {
    expect(reminderLabel(0, false)).toBe("В момент начала");
    expect(reminderLabel(15, false)).toBe("За 15 мин");
    expect(reminderLabel(60, false)).toBe("За час");
    expect(reminderLabel(120, false)).toBe("За 2 часа");
    expect(reminderLabel(1440, false)).toBe("За день");
    expect(reminderLabel(10080, false)).toBe("За неделю");
    expect(reminderLabel(-540, true)).toBe("В день события в 09:00");
    expect(reminderLabel(900, true)).toBe("За день в 09:00");
    expect(reminderLabel(2340, true)).toBe("За 2 дня в 09:00");
    expect(reminderLabel(9540, true)).toBe("За неделю в 09:00");
  });
});

describe("форма события", () => {
  const base = (patch: Partial<EventForm> = {}): EventForm => ({
    ...newEventForm("cal", TZ, new Date("2026-11-10T07:20:00Z")),
    title: "Планёрка",
    ...patch,
  });

  test("новое — со следующего часа на час", () => {
    const f = newEventForm("cal", TZ, new Date("2026-11-10T07:20:00Z"));
    expect([f.dayFrom, f.timeFrom, f.duration]).toEqual(["2026-11-10", "11:00", 60]);
    expect([f.color, f.video]).toEqual([null, false]);
    expect(f.weekdays).toEqual([2]);
    expect(f.reminders).toEqual([15]);
    const late = newEventForm("cal", TZ, new Date("2026-11-10T20:30:00Z"));
    expect([late.dayFrom, late.timeFrom, late.duration]).toEqual(["2026-11-11", "00:00", 60]);
    const drag = newEventForm("cal", TZ, new Date(), {
      day: "2026-11-12",
      time: "10:00",
      endDay: "2026-11-12",
      endTime: "11:45",
    });
    expect([drag.timeFrom, drag.duration]).toEqual(["10:00", 105]);
    const pick = newEventForm("cal", TZ, new Date(), {
      day: "2026-11-12",
      endDay: "2026-11-14",
      allDay: true,
    });
    expect([pick.allDay, pick.dayTo, pick.reminders]).toEqual([true, "2026-11-14", [-540]]);
  });

  test("проверки", () => {
    expect(formProblem(base({ title: " " }), TZ)).toBe("Напишите название");
    expect(formProblem(base({ duration: 0 }), TZ)).toBe("Выберите длительность");
    expect(formProblem(base({ freq: "weekly", weekdays: [] }), TZ)).toBe("Выберите дни недели");
    expect(formProblem(base({ freq: "daily", until: "2026-11-01" }), TZ)).toBe(
      "Повтор заканчивается раньше начала",
    );
    expect(formProblem(base({ freq: "monthly", monthdays: [] }), TZ)).toBe("Выберите числа месяца");
    expect(formProblem(base(), TZ)).toBeNull();
  });

  test("данные для базы: весь день и повтор", () => {
    const p = formPayload(
      base({
        allDay: true,
        dayFrom: "2026-11-27",
        dayTo: "2026-11-29",
        freq: "weekly",
        weekdays: [5, 1, 5],
        interval: 2,
      }),
      TZ,
    );
    expect(p.starts_at).toBe("2026-11-26T21:00:00.000Z");
    expect(p.ends_at).toBe("2026-11-29T21:00:00.000Z");
    expect(p.rrule).toEqual({ freq: "weekly", interval: 2, weekdays: [1, 5] });
    expect(p.tz).toBe(TZ);
    expect(base().monthdays).toEqual([10]);
    expect(formPayload(base({ freq: "monthly", monthdays: [31, 1, 1] }), TZ).rrule).toEqual({
      freq: "monthly",
      monthdays: [1, 31],
    });
  });

  test("правка всей серии из повторения — сдвиг времени серии", () => {
    // Серия с 2 ноября 10:00; правим повторение 9 ноября: 10:00 → 11:00.
    const f = base({
      dayFrom: "2026-11-09",
      timeFrom: "11:00",
      duration: 30,
    });
    const p = formPayload(f, TZ, {
      occStart: "2026-11-09T07:00:00Z",
      occEnd: "2026-11-09T07:30:00Z",
      seriesStart: "2026-11-02T07:00:00Z",
      seriesEnd: "2026-11-02T07:30:00Z",
    });
    expect([p.starts_at, p.ends_at]).toEqual([
      "2026-11-02T08:00:00.000Z",
      "2026-11-02T08:30:00.000Z",
    ]);
  });
});

describe("срок, цвет, звонок", () => {
  const base = (patch: Partial<EventForm> = {}): EventForm => ({
    ...newEventForm("cal", TZ, new Date("2026-11-10T07:20:00Z")),
    title: "Планёрка",
    ...patch,
  });

  test("длительность: шаг 15 минут до 4 часов, своя — тоже в списке", () => {
    const list = durationOptions();
    expect(list[0]).toBe(15);
    expect(list.at(-1)).toBe(240);
    expect(list).toHaveLength(16);
    expect(durationOptions(300).at(-1)).toBe(300);
    expect(durationOptions(50)).toContain(50);
    expect(durationLabel(90)).toBe("1 ч 30 мин");
    expect(durationLabel(45)).toBe("45 мин");
    expect(durationLabel(1500)).toBe("1 дн 1 ч");
  });

  test("конец — начало плюс длительность, через полночь тоже", () => {
    const p = formPayload(base({ dayFrom: "2026-11-10", timeFrom: "23:30", duration: 60 }), TZ);
    expect([p.starts_at, p.ends_at]).toEqual([
      "2026-11-10T20:30:00.000Z",
      "2026-11-10T21:30:00.000Z",
    ]);
    expect(formWhenText(base({ timeFrom: "11:00", duration: 90 }), TZ)).toBe(
      "Вторник, 10 ноября · 11:00–12:30 (1 ч 30 мин)",
    );
  });

  test("цвет и звонок уходят в базу, место — стирается", () => {
    const p = formPayload(base({ color: "tomato", video: true }), TZ);
    expect([p.color, p.video, p.location]).toEqual(["tomato", true, ""]);
    expect(eventColor("tomato", "blue")).toBe("#D50000");
    expect(eventColorOf("teal")?.hex).toBe("#5fb8b0");
    expect(eventColor(null, "blue")).toBe(calColor("blue"));
    expect(eventColor("нет-такого", "green")).toBe(calColor("green"));
  });
});

describe("адрес и ошибки", () => {
  test("адрес", () => {
    const id = "6f1c7a8e-2f4b-4b6e-9a51-0c1d2e3f4a5b";
    expect(calendarSearch({ event: id, at: "2026-11-10T07:00:00Z" })).toEqual({
      event: id,
      at: "2026-11-10T07:00:00Z",
    });
    expect(calendarSearch({ event: "x", at: "2026-11-10", settings: "new", invites: "1" })).toEqual(
      {
        settings: "new",
        invites: true,
      },
    );
    expect(calendarSearch({ settings: "drop table" })).toEqual({});
  });

  test("ошибки базы — понятным текстом", () => {
    expect(calErrorText(new Error("cal_forbidden"))).toBe("Нет прав на это действие в календаре");
    expect(calErrorText(new Error("cal_access_forbidden"))).toContain("всей компании");
    expect(calErrorText(new Error("что-то"))).toBe("что-то");
  });
});

describe("заголовок сетки", () => {
  test("месяц и год; на стыке — оба", () => {
    expect(rangeTitle("2026-12-21", "2026-12-28")).toBe("Декабрь 2026");
    expect(rangeTitle("2026-12-01", "2027-01-01")).toBe("Декабрь 2026");
    expect(rangeTitle("2026-12-25", "2026-12-26")).toBe("Декабрь 2026");
    expect(rangeTitle("2026-11-30", "2026-12-07")).toBe("Ноябрь – декабрь 2026");
    expect(rangeTitle("2026-12-28", "2027-01-04")).toBe("Декабрь 2026 – январь 2027");
  });
});
