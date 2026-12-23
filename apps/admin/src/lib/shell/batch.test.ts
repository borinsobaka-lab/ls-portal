import { describe, expect, test } from "bun:test";

import {
  createPartGlue,
  createShellLoader,
  dueParts,
  isMissingFunction,
  isShellPart,
  partsForNotif,
  SHELL_PARTS,
  ShellUnavailableError,
  type ShellLoaderDeps,
  type ShellPart,
} from "./batch";

/** Таймер под управлением теста. */
function manualTimer() {
  const queue: (() => void)[] = [];
  return {
    schedule: (run: () => void) => void queue.push(run),
    fire: () => queue.splice(0).forEach((run) => run()),
    size: () => queue.length,
  };
}

function setup(over: Partial<ShellLoaderDeps> = {}) {
  const timer = manualTimer();
  const calls: ShellPart[][] = [];
  const single: ShellPart[] = [];
  let clock = 0;
  const fetchOne = Object.fromEntries(
    SHELL_PARTS.map((p) => [
      p,
      async () => {
        single.push(p);
        return `one:${p}`;
      },
    ]),
  ) as ShellLoaderDeps["fetchOne"];
  const loader = createShellLoader({
    fetchParts: async (parts) => {
      calls.push(parts);
      return Object.fromEntries(parts.map((p) => [p, `all:${p}`]));
    },
    fetchOne,
    whenNull: { bugs: 0 },
    schedule: timer.schedule,
    now: () => clock,
    ...over,
  });
  return { loader, timer, calls, single, tick: (ms: number) => (clock += ms) };
}

describe("загрузчик счётчиков каркаса", () => {
  test("просьбы одного мгновения — один запрос, каждому своя часть", async () => {
    const { loader, timer, calls } = setup();
    const a = loader.load("chats");
    const b = loader.load("tasks");
    const again = loader.load("chats");
    expect(timer.size()).toBe(1);
    timer.fire();
    expect(await Promise.all([a, b, again])).toEqual(["all:chats", "all:tasks", "all:chats"]);
    expect(calls).toEqual([["chats", "tasks"]]);
  });

  test("следующая пачка — новый запрос", async () => {
    const { loader, timer, calls } = setup();
    const a = loader.load("chats");
    timer.fire();
    await a;
    const b = loader.load("notifications");
    timer.fire();
    await b;
    expect(calls).toEqual([["chats"], ["notifications"]]);
  });

  test("функции на сервере нет — прежние отдельные запросы, общий не дёргаем до срока", async () => {
    const { loader, timer, calls, single, tick } = setup({
      fetchParts: async () => {
        throw new ShellUnavailableError();
      },
      retryMs: 1000,
    });
    const a = loader.load("chats");
    const b = loader.load("calendar");
    timer.fire();
    expect(await Promise.all([a, b])).toEqual(["one:chats", "one:calendar"]);
    expect(loader.isLegacy()).toBe(true);
    // Пока срок не вышел — сразу отдельным запросом, без ожидания пачки.
    expect(await loader.load("tasks")).toBe("one:tasks");
    expect(timer.size()).toBe(0);
    expect(single).toEqual(["chats", "calendar", "tasks"]);
    expect(calls).toEqual([]);
    // Срок вышел — снова пробуем общий.
    tick(1001);
    expect(loader.isLegacy()).toBe(false);
    void loader.load("tasks").catch(() => {});
    expect(timer.size()).toBe(1);
  });

  test("часть пришла null — её отдельный запрос; «нет права» — готовое значение", async () => {
    const { loader, timer, single } = setup({
      fetchParts: async () => ({ chats: null, bugs: null, tasks: "all:tasks" }),
    });
    const all = Promise.all([loader.load("chats"), loader.load("bugs"), loader.load("tasks")]);
    timer.fire();
    expect(await all).toEqual(["one:chats", 0, "all:tasks"]);
    expect(single).toEqual(["chats"]);
  });

  test("сбой сети — ошибка всем, отката на отдельные запросы нет", async () => {
    const { loader, timer, single } = setup({
      fetchParts: async () => {
        throw new Error("Failed to fetch");
      },
    });
    const a = loader.load("chats");
    const b = loader.load("tasks");
    timer.fire();
    expect(await a.catch((e: Error) => e.message)).toBe("Failed to fetch");
    expect(await b.catch((e: Error) => e.message)).toBe("Failed to fetch");
    expect(single).toEqual([]);
    expect(loader.isLegacy()).toBe(false);
  });
});

describe("расписание и события", () => {
  test("без Realtime части спрашиваются с прежней частотой", () => {
    expect(dueParts(1)).toEqual(["chats"]);
    expect(dueParts(2)).toEqual(["notifications", "chats", "tasks"]);
    expect(dueParts(4)).toEqual(["notifications", "chats", "tasks", "calendar", "bugs", "club"]);
    expect(dueParts(8)).toEqual([...SHELL_PARTS]);
    // За 2 минуты: чаты — 8 раз, уведомления и задачи — 4, календарь — 2, Академия — 1.
    const count = (part: ShellPart) =>
      [1, 2, 3, 4, 5, 6, 7, 8].filter((t) => dueParts(t).includes(part)).length;
    expect(SHELL_PARTS.map(count)).toEqual([4, 8, 4, 2, 1, 2, 2]);
  });

  test("уведомление: свой счётчик и счётчик раздела", () => {
    expect(partsForNotif("task.overdue", true)).toEqual(["notifications", "tasks"]);
    expect(partsForNotif("cal.invite", true)).toEqual(["notifications", "calendar"]);
    expect(partsForNotif("chat.direct", false)).toEqual(["chats"]);
    expect(partsForNotif("company.birthday", true)).toEqual(["notifications"]);
    expect(partsForNotif("inbox.vk", false)).toEqual([]);
  });

  test("пачка событий — один сброс, части без повторов и в общем порядке", () => {
    const timer = manualTimer();
    const flushed: ShellPart[][] = [];
    const glue = createPartGlue((parts) => flushed.push(parts), 400, timer.schedule);
    glue(["tasks"]);
    glue(["notifications", "tasks"]);
    glue([]);
    expect(timer.size()).toBe(1);
    timer.fire();
    expect(flushed).toEqual([["notifications", "tasks"]]);
    // Пустая просьба таймер не заводит.
    glue([]);
    expect(timer.size()).toBe(0);
    glue(["chats"]);
    timer.fire();
    expect(flushed).toEqual([["notifications", "tasks"], ["chats"]]);
  });

  test("старый сервер узнаётся по коду и тексту ошибки", () => {
    expect(isMissingFunction({ code: "PGRST202", message: "x" })).toBe(true);
    expect(isMissingFunction({ code: "42883" })).toBe(true);
    expect(
      isMissingFunction({
        message:
          "Could not find the function public.portal_shell_counts(p_parts) in the schema cache",
      }),
    ).toBe(true);
    expect(isMissingFunction({ code: "42501", message: "forbidden" })).toBe(false);
    expect(isMissingFunction(null)).toBe(false);
  });

  test("часть из события проверяется", () => {
    expect(isShellPart("tasks")).toBe(true);
    expect(isShellPart("drop table")).toBe(false);
    expect(isShellPart(undefined)).toBe(false);
  });
});
