import { describe, expect, test } from "bun:test";

import { sortRows } from "@/lib/table-sort";
import {
  longMoment,
  matchRecurrence,
  recurrenceExample,
  recurrenceSort,
  type RecurrenceFilters,
} from "./recurrence";
import type { Recurrence, RecurrenceRule } from "./types";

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

describe("таблица регулярных", () => {
  const rec = (title: string, rule: RecurrenceRule, extra: Partial<Recurrence> = {}) =>
    ({
      title,
      rule,
      owner_id: "я",
      mine: true,
      task: { title },
      project: null,
      at_time: "09:00",
      active: true,
      next_run_at: null,
      last_task: null,
      ...extra,
    }) as Recurrence;
  const rows = [
    rec("Отчёт", { freq: "monthly", monthdays: [15, 1] }),
    rec("Планёрка", { freq: "weekly", weekdays: [3, 1] }, { at_time: "10:00" }),
    rec("Сверка", { freq: "weekly", weekdays: [1] }, { next_run_at: "2026-12-28T06:00:00Z" }),
    rec("Звонок", { freq: "after_close", after_days: 2 }, { active: false }),
    rec(
      "Касса",
      { freq: "daily" },
      {
        mine: false,
        owner_id: "анна",
        task: { title: "Касса", assignees: ["борис", "я"] },
        project: { id: "p1", title: "Казань", color: null, icon: null },
        next_run_at: "2026-12-25T06:00:00Z",
      },
    ),
  ];
  const by = (key: string, dir: "asc" | "desc" = "asc") =>
    sortRows(
      rows,
      { key, dir },
      recurrenceSort((id) => id),
    ).map((r) => r.title);
  const none: RecurrenceFilters = {
    whose: "all",
    freq: "all",
    state: "all",
    project: "all",
    assignee: "",
    creator: "",
  };
  const pick = (f: Partial<RecurrenceFilters>, q = "") =>
    rows.filter((r) => matchRecurrence(r, { ...none, ...f }, q)).map((r) => r.title);

  test("сортировка: периодичность — от частых к редким, без даты — в конце", () => {
    expect(by("rule")).toEqual(["Касса", "Сверка", "Планёрка", "Отчёт", "Звонок"]);
    expect(by("next").slice(0, 2)).toEqual(["Касса", "Сверка"]);
    expect(by("next", "desc").slice(0, 2)).toEqual(["Сверка", "Касса"]);
    expect(by("creator")[0]).toBe("Касса");
    expect(by("active").at(-1)).toBe("Звонок");
  });

  test("фильтры: периодичность, состояние, проект, люди, поиск", () => {
    expect(pick({})).toHaveLength(5);
    expect(pick({ freq: "weekly" })).toEqual(["Планёрка", "Сверка"]);
    expect(pick({ state: "off" })).toEqual(["Звонок"]);
    expect(pick({ project: "p1" })).toEqual(["Касса"]);
    expect(pick({ project: "none" })).toHaveLength(4);
    // Исполнитель не выбран — задачи ставятся владельцу.
    expect(pick({ assignee: "я" })).toHaveLength(5);
    expect(pick({ assignee: "борис" })).toEqual(["Касса"]);
    expect(pick({ creator: "анна", whose: "others" })).toEqual(["Касса"]);
    expect(pick({ whose: "mine" }, "ПЛАНЕРКА")).toEqual(["Планёрка"]);
  });
});
