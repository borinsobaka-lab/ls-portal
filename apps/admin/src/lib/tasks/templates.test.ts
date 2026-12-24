import { describe, expect, test } from "bun:test";

import {
  deadlineOffset,
  filledFields,
  filterTemplates,
  missingFields,
  NO_TEMPLATE_FILTERS,
  plainText,
  templateDeadline,
  templateFiles,
  templateFromTask,
  visibleFields,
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

describe("обязательные поля и «Показать больше»", () => {
  const tpl = {
    task: { title: "Счёт", assignees: ["a"], tags: [], deadline_days: 0 },
    required: ["files", "project", "head"],
  } as unknown as TaskTemplate;

  test("заполнено — как считает база: пустой чек-лист не в счёт, «в тот же день» — срок", () => {
    expect([...filledFields({ checklists: [{ title: "x", items: [{ text: " " }] }] })]).toEqual([]);
    expect([...filledFields({ deadline: 0, files: 1, head: "a" })]).toEqual([
      "head",
      "deadline",
      "files",
    ]);
  });

  test("видны заполненные в шаблоне, обязательные и те, где уже что-то стоит", () => {
    const seen = visibleFields(tpl, filledFields({ watchers: ["b"] }));
    expect([...seen].sort()).toEqual([
      "assignee",
      "deadline",
      "files",
      "head",
      "project",
      "watchers",
    ]);
  });

  test("не заполнены — в порядке формы", () => {
    expect(missingFields(tpl.required, filledFields({ project_id: "p" }))).toEqual([
      "head",
      "files",
    ]);
  });
});

test("файлы задачи — в шаблон: до 20, без лишних полей", () => {
  const f = {
    id: "1",
    path: "t/a.png",
    name: "a",
    mime: "image/png",
    size: 5,
    thumb: "t/a_t.webp",
  };
  const files = Array.from({ length: 25 }, () => ({ ...f, width: 10, height: 20 }));
  const out = templateFiles({ files } as unknown as TaskFull)!;
  expect(out.length).toBe(20);
  expect(out[0]).toEqual({
    path: "t/a.png",
    name: "a",
    mime: "image/png",
    size: 5,
    width: 10,
    height: 20,
    thumb: "t/a_t.webp",
  });
});

test("фильтры списка: область, проект, тег, отдел, автор, люди, содержимое; поиск — и по описанию", () => {
  const make = (id: string, p: object) =>
    ({ id, name: id, scope: "shared", targets: [], task: { title: id }, ...p }) as TaskTemplate;
  const list = [
    make("a", { scope: "custom", targets: [{ type: "unit", id: "u" }], created_by: "x" }),
    make("b", { task_project: { id: "p" }, task: { title: "b", tags: ["t"] } }),
    make("c", { scope: "project", project: { id: "p" }, description: "Для **бухгалтерии**" }),
  ];
  const ids = (f: object, q = "") =>
    filterTemplates(list, { ...NO_TEMPLATE_FILTERS, ...f }, q).map((t) => t.id);
  expect(ids({})).toEqual(["a", "b", "c"]);
  expect(ids({ scope: "custom" })).toEqual(["a"]);
  expect(ids({ project: "p" })).toEqual(["b", "c"]);
  expect(ids({ tag: "t" })).toEqual(["b"]);
  expect(ids({ target: "unit:u", author: "x" })).toEqual(["a"]);
  expect(ids({}, "бухгалт")).toEqual(["c"]);
  const people = [
    make("d", { required: [], task: { title: "d", assignees: ["a", "b"], head: "c" } }),
    make("e", { required: ["files"], task: { title: "e", watchers: ["a"], deadline_days: 0 } }),
  ];
  const who = (f: object) =>
    filterTemplates(people, { ...NO_TEMPLATE_FILTERS, ...f }, "").map((t) => t.id);
  expect(who({ assignee: "b" })).toEqual(["d"]);
  expect(who({ head: "c", assignee: "a" })).toEqual(["d"]);
  expect(who({ watcher: "a" })).toEqual(["e"]);
  expect(who({ coassignee: "a" })).toEqual([]);
  expect(who({ has: "deadline" })).toEqual(["e"]);
  expect(who({ has: "required" })).toEqual(["e"]);
  expect(who({ has: "nobody" })).toEqual(["e"]);
  // Фильтры, запомненные до появления новых, — без их ключей.
  expect(filterTemplates(people, { scope: "all" } as never, "").length).toBe(2);
  expect(plainText("## Для **всех**\n- [сайт](https://a.b)")).toBe("Для всех - сайт");
});
