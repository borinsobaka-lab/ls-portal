import { describe, expect, test } from "bun:test";

import { longMoment, recurrenceExample } from "./recurrence";
import type { RecurrenceRule } from "./types";

const tz = "Europe/Moscow";
// Среда 23.12.2026, 12:00 МСК.
const env = { now: new Date("2026-12-23T09:00:00Z"), tz, workdayEnd: "18:00", cal: new Map() };
const run = (
  rule: RecurrenceRule,
  time: string,
  deadline_days: number | null = null,
  deadline_time: string | null = null,
  firstPosted = false,
) => {
  const e = recurrenceExample(rule, time, { deadline_days, deadline_time }, env, firstPosted);
  return e && [e.posted.toISOString(), e.deadline?.toISOString() ?? null, e.late];
};

describe("пример регулярной задачи", () => {
  test("время сегодня не прошло — сегодня, прошло — следующий подходящий день", () => {
    expect(run({ freq: "daily" }, "15:00")).toEqual(["2026-12-23T12:00:00.000Z", null, false]);
    expect(run({ freq: "daily" }, "09:00")?.[0]).toBe("2026-12-24T06:00:00.000Z");
    expect(run({ freq: "daily" }, "15:00", null, null, true)?.[0]).toBe("2026-12-24T12:00:00.000Z");
    expect(run({ freq: "weekly", weekdays: [1] }, "09:00")?.[0]).toBe("2026-12-28T06:00:00.000Z");
  });

  test("числа месяца: нет такого числа — последний день", () => {
    const feb = { ...env, now: new Date("2027-02-10T09:00:00Z") };
    const e = recurrenceExample({ freq: "monthly", monthdays: [31] }, "09:00", {}, feb);
    expect(e?.posted.toISOString()).toBe("2027-02-28T06:00:00.000Z");
  });

  test("срок — рабочими днями от появления, выходной сдвигается", () => {
    expect(run({ freq: "weekly", weekdays: [5] }, "09:00", 1)?.[1]).toBe(
      "2026-12-28T15:00:00.000Z",
    );
    expect(run({ freq: "weekly", weekdays: [6] }, "09:00", 0, "12:00")?.[1]).toBe(
      "2026-12-28T09:00:00.000Z",
    );
  });

  test("срок раньше появления", () => {
    expect(run({ freq: "workdays" }, "15:00", 0, "14:00")?.[2]).toBe(true);
    expect(run({ freq: "workdays" }, "15:00", 0)?.[2]).toBe(false);
  });

  test("после выполнения прошлой — даты заранее нет; дата словами", () => {
    expect(run({ freq: "after_close", after_days: 1 }, "09:00")).toBeNull();
    expect(longMoment(new Date("2026-12-28T06:00:00Z"), tz)).toBe("понедельник, 28 декабря, 09:00");
  });
});
