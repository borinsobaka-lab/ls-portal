import { describe, expect, test } from "bun:test";

import type { CalEvent } from "@/lib/calendar/types";

import { lastDayOf, pooled, requireOccurrence, seriesTimeChanged } from "./calendar-common.server";

const series = {
  rrule: { freq: "weekly", weekdays: [1, 3] },
  starts_at: "2026-11-02T07:00:00+00:00",
  ends_at: "2026-11-02T08:00:00+00:00",
  all_day: false,
  tz: "Europe/Moscow",
} as Pick<CalEvent, "rrule" | "starts_at" | "ends_at" | "all_day" | "tz">;

describe("правка серии: сбросит ли отдельные повторения", () => {
  test("название, описание, участники — не сбрасывают", () => {
    expect(seriesTimeChanged(series, { title: "Новое", attendees: [], reminders: [5] })).toBe(
      false,
    );
  });
  test("то же время другим написанием — не сбрасывает", () => {
    expect(
      seriesTimeChanged(series, {
        all_day: false,
        starts_at: "2026-11-02T10:00:00+03:00",
        ends_at: "2026-11-02T08:00:00.000Z",
        tz: "Europe/Moscow",
        rrule: { weekdays: [1, 3], freq: "weekly" },
      }),
    ).toBe(false);
  });
  test("время, «весь день», пояс, повтор — сбрасывают", () => {
    expect(seriesTimeChanged(series, { starts_at: "2026-11-02T09:00:00Z" })).toBe(true);
    expect(seriesTimeChanged(series, { ends_at: "2026-11-02T09:00:00Z" })).toBe(true);
    expect(seriesTimeChanged(series, { all_day: true })).toBe(true);
    expect(seriesTimeChanged(series, { tz: "Asia/Novosibirsk" })).toBe(true);
    expect(seriesTimeChanged(series, { rrule: { freq: "weekly", weekdays: [1] } })).toBe(true);
    expect(seriesTimeChanged(series, { rrule: null })).toBe(true);
  });
  test("обычное событие — нечего сбрасывать", () => {
    expect(
      seriesTimeChanged({ ...series, rrule: null }, { starts_at: "2026-11-05T09:00:00Z" }),
    ).toBe(false);
  });
});

describe("повторение серии", () => {
  const e = { rrule: series.rrule, occ_start: "2026-11-04T07:00:00+00:00" } as CalEvent;
  test("есть в этот момент — проходит, и без occurrence тоже", () => {
    expect(() => requireOccurrence(e, "2026-11-04T10:00:00+03:00")).not.toThrow();
    expect(() => requireOccurrence(e, undefined)).not.toThrow();
  });
  test("нет в этот момент — отказ", () => {
    expect(() => requireOccurrence(e, "2026-11-05T10:00:00+03:00")).toThrow(/нет повторения/);
  });
  test("у обычного события occurrence не проверяется", () => {
    expect(() =>
      requireOccurrence({ ...e, rrule: null } as CalEvent, "2026-11-05T10:00:00+03:00"),
    ).not.toThrow();
  });
});

describe("последний день периода", () => {
  test("период до полуночи — день до неё", () => {
    expect(lastDayOf("2026-12-25T21:00:00.000Z", "Europe/Moscow")).toBe("2026-12-25");
  });
  test("период до середины дня — этот день", () => {
    expect(lastDayOf("2026-12-25T12:00:00.000Z", "Europe/Moscow")).toBe("2026-12-25");
    expect(lastDayOf("2026-12-25T21:00:01.000Z", "Europe/Moscow")).toBe("2026-12-26");
  });
});

describe("запросы пачкой с пределом", () => {
  test("порядок ответов сохраняется, одновременно — не больше предела", async () => {
    let running = 0;
    let peak = 0;
    const out = await pooled([5, 1, 4, 2, 3, 0, 6], 3, async (n) => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, n));
      running -= 1;
      return n * 2;
    });
    expect(out).toEqual([10, 2, 8, 4, 6, 0, 12]);
    expect(peak).toBe(3);
  });
  test("пустой список", async () => {
    expect(await pooled([], 6, async (x) => x)).toEqual([]);
  });
});
