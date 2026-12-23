import { describe, expect, test } from "bun:test";

import {
  deadlineOffset,
  templateDeadline,
  templateFromTask,
  matchTemplate,
  whoText,
} from "./templates";
import type { TaskFull, TaskTemplate } from "./types";

const TZ = "Europe/Moscow";
const cal = new Map();
const name = (id: string) => ({ a: "Анна", b: "Борис", c: "Вера" })[id] ?? id;

describe("шаблоны задач", () => {
  test("срок: рабочие дни, выходные пропускаются", () => {
    // Пятница 25.12.2026 12:00 МСК.
    const now = new Date("2026-12-25T09:00:00Z");
    const at = (deadline_days: number | null, deadline_time: string | null = null) =>
      templateDeadline({ deadline_days, deadline_time }, now, TZ, "18:00", cal);
    expect(at(null)).toBeNull();
    expect(at(0)).toBe("2026-12-25T15:00:00.000Z");
    expect(at(1)).toBe("2026-12-28T15:00:00.000Z");
    expect(at(2, "10:30")).toBe("2026-12-29T07:30:00.000Z");
  });

  test("«сегодня» — по поясу человека", () => {
    // 23.12 20:40 UTC — в Тбилиси уже 24-е.
    const now = new Date("2026-12-23T20:40:00Z");
    expect(templateDeadline({ deadline_days: 0 }, now, "Asia/Tbilisi", "18:00", cal)).toBe(
      "2026-12-24T14:00:00.000Z",
    );
  });

  test("из задачи: люди по ролям, без срока и без картинок описания", () => {
    const t = templateFromTask({
      title: "Отчёт",
      description: [
        { type: "paragraph", content: [] },
        { type: "image", props: { url: "kbfile:tasks/1/x.webp" } },
      ],
      project_id: null,
      members: [
        { user_id: "a", role: "creator" },
        { user_id: "b", role: "assignee" },
        { user_id: "c", role: "watcher" },
      ],
      checklists: [{ title: "Ч", items: [{ text: "п", assignee_id: null, done: true }] }],
      tags: [{ id: "t1" }],
      urgent: true,
      deadline: "2026-12-25T09:00:00Z",
    } as unknown as TaskFull);
    expect(t.assignees).toEqual(["b"]);
    expect(t.watchers).toEqual(["c"]);
    expect(t.description).toEqual([{ type: "paragraph", content: [] }]);
    expect(t.checklists).toEqual([{ title: "Ч", items: [{ text: "п", assignee_id: null }] }]);
    expect(t.deadline_days).toBeNull();
    expect("deadline" in t).toBe(false);
  });

  test("подпись и поиск", () => {
    expect(whoText({ title: "x", assignees: ["a", "b"], mode: "separate" }, name)).toBe(
      "Отдельная каждому (2): Анна, Борис · без срока",
    );
    expect(whoText({ title: "x", deadline_days: 1 }, name, "Исполнитель не выбран")).toBe(
      "Исполнитель не выбран · срок — через 1 рабочий день",
    );
    const tpl = { name: "Приём", task: { title: "Новый тренёр" } } as TaskTemplate;
    expect(matchTemplate(tpl, "тренер прием")).toBe(true);
    expect(matchTemplate(tpl, "тренер отчёт")).toBe(false);
    expect(matchTemplate(tpl, "тренер")).toBe(true);
    expect(matchTemplate(tpl, "")).toBe(true);
  });
});

test("срок → «через N рабочих дней»: обратно к templateDeadline, выходной — к рабочему дню", () => {
  const tz = "Europe/Moscow";
  const now = new Date("2026-12-04T09:00:00Z"); // пятница
  const back = (iso: string | null) => deadlineOffset(iso, now, tz, cal);
  expect(back(null)).toEqual({ deadline_days: null, deadline_time: null });
  expect(back("2026-12-04T15:00:00Z")).toEqual({ deadline_days: 0, deadline_time: "18:00" });
  // Суббота и понедельник — следующий рабочий день.
  expect(back("2026-12-05T15:00:00Z").deadline_days).toBe(1);
  expect(back("2026-12-07T15:00:00Z").deadline_days).toBe(1);
  expect(back("2026-12-09T07:30:00Z")).toEqual({ deadline_days: 3, deadline_time: "10:30" });
  expect(templateDeadline(back("2026-12-09T07:30:00Z"), now, tz, "18:00", cal)).toBe(
    "2026-12-09T07:30:00.000Z",
  );
});
