import { describe, expect, test } from "bun:test";

import {
  freshComments,
  statusSteps,
  taskCrumbs,
  batchText,
  deadlineColumn,
  emptyTaskFields,
  eventText,
  filtersToParams,
  hasExtraFilters,
  formatDeadline,
  localDay,
  localTime,
  matchTaskFilters,
  isOverdue,
  quickDeadlines,
  taskPerms,
  zoned,
  rememberedTaskFilters,
} from "./logic";
import { parseTaskFilters } from "./search";
import type { TaskFull } from "./types";
import { dayKind, parseIsDayOff, type DayKind } from "./work-calendar";
import { yearsToLoad } from "./worker.server";

const MSK = "Europe/Moscow";
const NSK = "Asia/Novosibirsk";
const noCal = new Map<string, DayKind>();

describe("время в поясе человека", () => {
  test("день и время — в поясе, а не по UTC", () => {
    const d = new Date("2026-11-13T22:30:00Z");
    expect(localDay(d, MSK)).toBe("2026-11-14");
    expect(localTime(d, MSK)).toBe("01:30");
    expect(localDay(d, "UTC")).toBe("2026-11-13");
  });

  test("«18:00 в Новосибирске» — 11:00 UTC", () => {
    expect(zoned("2026-11-14", "18:00", NSK).toISOString()).toBe("2026-11-14T11:00:00.000Z");
    expect(zoned("2026-11-14", "18:00", MSK).toISOString()).toBe("2026-11-14T15:00:00.000Z");
  });

  test("подпись срока", () => {
    const now = new Date("2026-11-12T09:00:00Z"); // чт, 12:00 по Москве
    expect(formatDeadline("2026-11-12T15:00:00Z", MSK, now)).toBe("сегодня, 18:00");
    expect(formatDeadline("2026-11-13T15:00:00Z", MSK, now)).toBe("завтра, 18:00");
    expect(formatDeadline("2026-11-17T07:30:00Z", MSK, now)).toBe("вт 17.11, 10:30");
    expect(formatDeadline("2027-01-05T07:30:00Z", MSK, now)).toBe("05.01.2027, 10:30");
  });
});

describe("производственный календарь", () => {
  test("ответ isdayoff.ru: длина года и цифры", () => {
    expect(parseIsDayOff(2026, "0".repeat(365))).toBe("0".repeat(365));
    expect(parseIsDayOff(2028, "0".repeat(365))).toBeNull();
    expect(parseIsDayOff(2026, "100")).toBeNull();
    expect(parseIsDayOff(2026, `${"0".repeat(364)}9`)).toBeNull();
  });

  test("нет дня в календаре — суббота и воскресенье выходные", () => {
    expect(dayKind("2026-11-14", noCal)).toBe("off");
    expect(dayKind("2026-11-13", noCal)).toBe("work");
    expect(dayKind("2026-11-04", new Map([["2026-11-04", "off" as const]]))).toBe("off");
  });

  test("годы для загрузки: текущий, с октября — и следующий", () => {
    expect(yearsToLoad([], new Date("2026-03-01T00:00:00Z"))).toEqual([2026]);
    expect(yearsToLoad([2026], new Date("2026-10-15T00:00:00Z"))).toEqual([2027]);
    expect(yearsToLoad([2026, 2027], new Date("2026-12-01T00:00:00Z"))).toEqual([]);
  });
});

describe("просрочка", () => {
  const past = "2026-11-01T10:00:00Z";
  const now = new Date("2026-11-12T09:00:00Z");
  test("открытая со сроком в прошлом — просрочена, сданная на проверку и закрытая — нет", () => {
    expect(isOverdue({ deadline: past, status: "in_progress" }, now)).toBe(true);
    expect(isOverdue({ deadline: past, status: "deferred" }, now)).toBe(true);
    expect(isOverdue({ deadline: past, status: "review" }, now)).toBe(false);
    expect(isOverdue({ deadline: past, status: "done" }, now)).toBe(false);
    expect(isOverdue({ deadline: null, status: "new" }, now)).toBe(false);
  });
});

describe("быстрые сроки по рабочим дням", () => {
  test("четверг: сегодня, завтра (пт), конец недели (пт), через неделю (чт)", () => {
    const now = new Date("2026-11-12T09:00:00Z"); // чт 12:00 МСК
    const q = quickDeadlines(now, MSK, "18:00:00", noCal);
    expect(q.map((x) => x.label)).toEqual(["Сегодня", "Завтра", "Конец недели", "Через неделю"]);
    expect(q.map((x) => x.date.toISOString())).toEqual([
      "2026-11-12T15:00:00.000Z",
      "2026-11-13T15:00:00.000Z",
      "2026-11-13T15:00:00.000Z",
      "2026-11-19T15:00:00.000Z",
    ]);
  });

  test("пятница после конца дня: сегодня — до 23:59, следующий — понедельник", () => {
    const now = new Date("2026-11-13T16:00:00Z"); // пт 19:00 МСК
    const q = quickDeadlines(now, MSK, "18:00", noCal);
    expect(q[0].hint).toBe("до 23:59");
    expect(q[1].label).toBe("пн 16.11");
    // Конец недели в прошлом не предлагаем — пятница следующей недели.
    expect(localDay(q[2].date, MSK)).toBe("2026-11-20");
  });

  test("праздник пропускается", () => {
    const now = new Date("2026-11-03T09:00:00Z"); // вт; 4 ноября — праздник
    const cal = new Map<string, DayKind>([["2026-11-04", "off"]]);
    const q = quickDeadlines(now, MSK, "18:00", cal);
    expect(localDay(q[1].date, MSK)).toBe("2026-11-05");
  });
});

describe("группа по сроку", () => {
  const now = new Date("2026-11-11T09:00:00Z"); // ср 12:00 МСК
  test("колонка по сроку", () => {
    expect(deadlineColumn(null, now, MSK)).toBe("none");
    expect(deadlineColumn("2026-11-10T15:00:00Z", now, MSK)).toBe("overdue");
    expect(deadlineColumn("2026-11-11T15:00:00Z", now, MSK)).toBe("today");
    expect(deadlineColumn("2026-11-12T15:00:00Z", now, MSK)).toBe("tomorrow");
    expect(deadlineColumn("2026-11-15T15:00:00Z", now, MSK)).toBe("week");
    expect(deadlineColumn("2026-11-20T15:00:00Z", now, MSK)).toBe("next");
    expect(deadlineColumn("2026-12-20T15:00:00Z", now, MSK)).toBe("later");
  });
});

describe("права и действия", () => {
  test("исполнитель при проверке — «На проверку», постановщик — «Завершить»", () => {
    const base = { status: "in_progress" as const, requires_review: true };
    const worker = taskPerms({ ...base, my_roles: ["assignee"] });
    expect(worker.actions.map((a) => a.label)).toEqual(["На проверку", "Отложить"]);
    expect(worker.deadline).toBe("reason");
    const first = { ...base, my_roles: ["assignee" as const], deadline: null };
    expect(taskPerms(first).deadline).toBe("free");
    expect(taskPerms({ ...first, deadline_rule: "forbid" }).deadline).toBeNull();
    expect(worker.edit).toBe(false);
    const boss = taskPerms({ ...base, my_roles: ["creator"] });
    // Руководитель задачи — с правами постановщика (решение владельца 2026-12-24).
    expect(taskPerms({ ...base, my_roles: ["head"] })).toEqual(boss);
    expect(boss.actions.map((a) => a.action)).toEqual(["complete", "defer", "cancel"]);
    expect(boss.actions[0].label).toBe("Завершить");
    expect(boss.deadline).toBe("free");
  });

  test("статус списком: куда можно перевести и каким действием", async () => {
    const { statusOptions } = await import("./logic");
    const worker = statusOptions({
      status: "in_progress",
      requires_review: true,
      my_roles: ["assignee"],
    });
    expect(worker).toEqual([
      { status: "in_progress", action: null },
      { status: "deferred", action: "defer" },
      { status: "review", action: "complete" },
    ]);
    const review = statusOptions({
      status: "review",
      requires_review: true,
      my_roles: ["creator"],
    });
    expect(review).toEqual([
      { status: "in_progress", action: "return" },
      { status: "review", action: null },
      { status: "done", action: "accept" },
      { status: "cancelled", action: "cancel" },
    ]);
    const watcher = statusOptions({ status: "new", requires_review: false, my_roles: ["watcher"] });
    expect(watcher).toEqual([{ status: "new", action: null }]);
  });

  test("время в ленте комментариев", async () => {
    const { relTime } = await import("./logic");
    const now = Date.parse("2026-12-18T12:00:00Z");
    expect(relTime("2026-12-18T11:59:40Z", MSK, now)).toBe("только что");
    expect(relTime("2026-12-18T11:55:00Z", MSK, now)).toBe("5 минут назад");
    expect(relTime("2026-12-18T10:00:00Z", MSK, now)).toBe("2 часа назад");
    expect(relTime("2026-12-18T05:00:00Z", MSK, now)).toBe("18.12.2026, 08:00");
  });

  test("соисполнитель не завершает и не двигает срок, наблюдатель — ничего", () => {
    const co = taskPerms({ status: "new", requires_review: false, my_roles: ["coassignee"] });
    expect(co.actions.map((a) => a.action)).toEqual(["start", "defer"]);
    expect(co.deadline).toBeNull();
    const watcher = taskPerms({ status: "new", requires_review: false, my_roles: ["watcher"] });
    expect(watcher.actions).toEqual([]);
    expect(watcher.work).toBe(false);
  });

  test("на проверке у постановщика — принять или вернуть", () => {
    const p = taskPerms({ status: "review", requires_review: true, my_roles: ["creator"] });
    expect(p.actions.map((a) => a.action)).toEqual(["accept", "return", "cancel"]);
  });

  test("завершённая: постановщику — одна кнопка возврата, исполнителю — «Возобновить»", () => {
    const done = { status: "done" as const, requires_review: false };
    expect(taskPerms({ ...done, my_roles: ["creator"] }).actions.map((a) => a.action)).toEqual([
      "return",
    ]);
    expect(taskPerms({ ...done, my_roles: ["assignee"] }).actions.map((a) => a.action)).toEqual([
      "reopen",
    ]);
    const cancelled = taskPerms({
      status: "cancelled",
      requires_review: false,
      my_roles: ["creator"],
    });
    expect(cancelled.actions.map((a) => a.action)).toEqual(["reopen"]);
  });
});

describe("подписи", () => {
  test("сводка постановки", () => {
    expect(batchText({ total: 86, done: 60, cancelled: 0, overdue: 6 })).toBe(
      "86 задач: 60 готово, 26 в работе, 6 просрочено",
    );
    expect(batchText({ total: 2, done: 0, cancelled: 0, overdue: 0 })).toBe(
      "2 задачи: 0 готово, 2 в работе",
    );
  });

  test("история", () => {
    const name = (id: string) => ({ a: "Анна", b: "Борис" })[id] ?? id;
    const ev = (kind: string, data: Record<string, unknown>) => ({
      id: 1,
      actor_id: "a",
      kind,
      data,
      reason: null,
      created_at: "",
    });
    expect(eventText(ev("status", { from: "review", to: "in_progress" }), name, MSK)).toBe(
      "статус: На проверке → В работе",
    );
    expect(eventText(ev("delegated", { from: "a", to: "b" }), name, MSK)).toBe(
      "передал(а) задачу: Анна → Борис",
    );
    expect(eventText(ev("deadline", { from: null, to: "2026-11-14T15:00:00Z" }), name, MSK)).toBe(
      "срок: без срока → 14.11.2026, 18:00",
    );
    expect(
      eventText(
        ev("members", { added: [{ user_id: "b", role: "coassignee" }], removed: [] }),
        name,
        MSK,
      ),
    ).toBe("добавил(а): Борис (соисполнитель)");
  });
});

describe("фильтры", () => {
  test("из адреса — только допустимое", () => {
    expect(
      parseTaskFilters({
        role: "do",
        status: "new,bad,review",
        deadline: "overdue",
        dfrom: "2026-13",
        q: "отчёт",
        done: "1",
        creator: "not-a-uuid",
      }),
    ).toEqual({
      role: "do",
      status: ["new", "review"],
      deadline: "overdue",
      q: "отчёт",
      done: true,
    });
  });

  test("в параметры RPC", () => {
    const p = filtersToParams({ role: "assigned", deadline: "range", dfrom: "2026-11-01" });
    expect(p).toMatchObject({
      role: "assigned",
      deadline: "range",
      deadline_from: "2026-11-01",
      show_done: false,
    });
    expect(filtersToParams({}).role).toBe("all");
  });
});

describe("веха 4: повтор и фильтры", () => {
  test("подпись расписания", async () => {
    const { recurrenceText } = await import("./logic");
    expect(recurrenceText({ freq: "daily" }, "09:00:00")).toBe("Каждый день в 09:00");
    expect(recurrenceText({ freq: "weekly", weekdays: [3, 1] }, "10:30")).toBe("По пн, ср в 10:30");
    expect(recurrenceText({ freq: "monthly", monthday: 5 }, "09:00")).toBe(
      "Каждый месяц 5-го в 09:00",
    );
    expect(recurrenceText({ freq: "monthly", monthdays: [15, 1] }, "09:00")).toBe(
      "Каждый месяц 1, 15-го в 09:00",
    );
    expect(recurrenceText({ freq: "after_close", after_days: 2 }, "09:00")).toBe(
      "Через 2 дня после выполнения прошлой, в 09:00",
    );
  });

  test("статусы из адреса — массивом, как их пишет роутер", () => {
    expect(parseTaskFilters({ status: ["review", "bad"] })).toEqual({ status: ["review"] });
  });

  test("завершённые за период — в адресе и в RPC", () => {
    const f = parseTaskFilters({ zfrom: "2026-12-01", zto: "2026-12-07", all: true });
    expect(f).toEqual({ zfrom: "2026-12-01", zto: "2026-12-07", all: true });
    expect(filtersToParams(f)).toMatchObject({
      completed_from: "2026-12-01",
      completed_to: "2026-12-07",
      scope: "all",
    });
  });

  test("проект и подчинённые — в адресе и в RPC", () => {
    const f = parseTaskFilters({ project: "11111111-1111-4111-8111-111111111111", team: "1" });
    expect(f).toEqual({ project: "11111111-1111-4111-8111-111111111111", team: true });
    expect(filtersToParams(f)).toMatchObject({ scope: "team", project: f.project });
  });
});

describe("группировка списка", () => {
  const task = (
    title: string,
    patch: { project?: string; assignee?: string; status?: string; deadline?: string | null },
  ) => ({
    title,
    project: patch.project
      ? { id: patch.project, title: patch.project, color: null, icon: null }
      : null,
    members: patch.assignee ? [{ user_id: patch.assignee, role: "assignee" as const }] : [],
    status: (patch.status ?? "new") as "new",
    deadline: patch.deadline ?? null,
  });
  const ctx = { now: new Date("2026-12-09T09:00:00Z"), tz: MSK, name: (id: string) => id };
  const titles = (gs: { title: string; rows: { title: string }[] }[]) =>
    gs.map((g) => [g.title, g.rows.map((r) => r.title)]);

  test("по проекту и исполнителю: по алфавиту, «без» — в конце, порядок строк сохраняется", async () => {
    const { groupTasks } = await import("./logic");
    const rows = [
      task("1", { project: "Яхта", assignee: "Борис" }),
      task("2", {}),
      task("3", { project: "Афиша", assignee: "Анна" }),
      task("4", { project: "Яхта", assignee: "Анна" }),
    ];
    expect(titles(groupTasks(rows, "project", ctx))).toEqual([
      ["Афиша", ["3"]],
      ["Яхта", ["1", "4"]],
      ["Без проекта", ["2"]],
    ]);
    expect(titles(groupTasks(rows, "assignee", ctx))).toEqual([
      ["Анна", ["3", "4"]],
      ["Борис", ["1"]],
      ["Без исполнителя", ["2"]],
    ]);
  });

  test("по статусу и сроку: свой порядок, завершённые по сроку — отдельно", async () => {
    const { groupTasks } = await import("./logic");
    const rows = [
      task("готова", { status: "done", deadline: "2026-12-01T10:00:00Z" }),
      task("позже", { deadline: "2027-03-01T10:00:00Z" }),
      task("сегодня", { status: "in_progress", deadline: "2026-12-09T15:00:00Z" }),
      task("просрочена", { deadline: "2026-12-08T10:00:00Z" }),
      task("без срока", {}),
    ];
    expect(groupTasks(rows, "deadline", ctx).map((g) => g.title)).toEqual([
      "Без срока",
      "Просрочены",
      "Сегодня",
      "Позже",
      "Завершены",
    ]);
    expect(groupTasks(rows, "status", ctx).map((g) => g.title)).toEqual([
      "Новая",
      "В работе",
      "Завершена",
    ]);
  });

  test("группировка — в адресе, но не фильтр и не уходит в базу", () => {
    const f = parseTaskFilters({ group: "assignee", role: "do" });
    expect(f).toEqual({ group: "assignee", role: "do" });
    expect(parseTaskFilters({ group: "bad" })).toEqual({});
    expect(hasExtraFilters(f)).toBe(false);
    expect(filtersToParams(f)).not.toHaveProperty("group");
  });
});

describe("этап 2: сообщение, порядок, история", () => {
  test("название из сообщения — первая непустая строка, до 300 знаков", async () => {
    const { titleFromMessage } = await import("./logic");
    expect(titleFromMessage("\n  Отчёт по Казани  \nподробности")).toBe("Отчёт по Казани");
    const long = titleFromMessage("а".repeat(400));
    expect(long.length).toBe(300);
    expect(long.endsWith("…")).toBe(true);
    expect(titleFromMessage("")).toBe("");
  });

  test("порядок списка — в адресе и в RPC, но не фильтр", async () => {
    const { filtersToParams, hasExtraFilters } = await import("./logic");
    expect(parseTaskFilters({ sort: "urgent" })).toEqual({ sort: "urgent" });
    expect(parseTaskFilters({ sort: "bad" })).toEqual({});
    expect(filtersToParams({}).sort).toBe("deadline");
    expect(filtersToParams({ sort: "created" }).sort).toBe("created");
    expect(hasExtraFilters({ sort: "urgent" })).toBe(false);
  });

  test("сортировка по столбцу: адрес, RPC и нажатия на заголовок", async () => {
    const { cleanFilters, filtersToParams, hasExtraFilters, taskColumnSort, toggleTaskSort } =
      await import("./logic");
    expect(parseTaskFilters({ sort: "assignee", dir: "desc" })).toEqual({
      sort: "assignee",
      dir: "desc",
    });
    expect(parseTaskFilters({ dir: "desc" })).toEqual({ dir: "desc" });
    // «Срочные» и «Новые — первыми» — не столбцы: направления у них нет.
    expect(parseTaskFilters({ sort: "urgent", dir: "desc" })).toEqual({ sort: "urgent" });
    expect(parseTaskFilters({ sort: "status", dir: "asc" })).toEqual({ sort: "status" });
    expect(filtersToParams({}).dir).toBe("asc");
    expect(filtersToParams({ sort: "status", dir: "desc" })).toMatchObject({
      sort: "status",
      dir: "desc",
    });
    expect(hasExtraFilters({ sort: "status", dir: "desc" })).toBe(false);

    expect(taskColumnSort({})).toEqual({ key: "deadline", dir: "asc" });
    expect(taskColumnSort({ sort: "created" })).toBeNull();
    // Столбец: по возрастанию → по убыванию → порядок по умолчанию.
    const click = (f: Parameters<typeof toggleTaskSort>[0], key: string) =>
      cleanFilters(toggleTaskSort(f, key));
    expect(click({}, "assignee")).toEqual({ sort: "assignee" });
    expect(click({ sort: "assignee" }, "assignee")).toEqual({ sort: "assignee", dir: "desc" });
    expect(click({ sort: "assignee", dir: "desc" }, "assignee")).toEqual({});
    // Срок и так первый: первое нажатие — сразу по убыванию.
    expect(click({}, "deadline")).toEqual({ dir: "desc" });
    expect(click({ dir: "desc" }, "deadline")).toEqual({});
    expect(click({ dir: "desc" }, "status")).toEqual({ sort: "status" });
  });

  test("история: подзадачи и результат", async () => {
    const { eventText } = await import("./logic");
    const ev = (kind: string, data: Record<string, unknown>) =>
      eventText({ id: 1, actor_id: null, kind, data, reason: null, created_at: "" }, () => "", MSK);
    expect(ev("subtask", { number: 12, title: "Ремонт" })).toBe("добавил(а) подзадачу «Ремонт»");
    expect(ev("subtask_status", { number: 12, title: "Ремонт", to: "done" })).toBe(
      "подзадача «Ремонт» — завершена",
    );
    expect(ev("parent", { from: null, to: 7 })).toBe("сделал(а) подзадачей другой задачи");
    expect(ev("parent", { from: 7, to: null })).toBe("отвязал(а) от родительской задачи");
    expect(ev("result", { cleared: false })).toBe("написал(а) результат");
  });
});

describe("мой план", () => {
  test("порядок колонки после переноса", async () => {
    const { planColumnCards, planMoveOrder } = await import("./logic");
    const card = (id: string, column_id: string | null, sort_order: number) => ({
      column_id,
      sort_order,
      task: { id },
    });
    const cards = [card("a", "x", 1), card("b", "x", 0), card("c", null, 0), card("d", "x", 2)];
    expect(planColumnCards(cards, "x").map((c) => c.task.id)).toEqual(["b", "a", "d"]);
    // Из «Не разобрано» — перед «a».
    expect(planMoveOrder(cards, "c", "x", "a")).toEqual(["b", "c", "a", "d"]);
    // Внутри колонки — в конец.
    expect(planMoveOrder(cards, "b", "x", null)).toEqual(["a", "d", "b"]);
    // В пустую колонку.
    expect(planMoveOrder(cards, "a", "y", null)).toEqual(["a"]);
    // Перед собой — место не меняется.
    expect(planMoveOrder(cards, "a", "x", "a")).toEqual(["b", "a", "d"]);
  });
});

describe("теги", () => {
  test("тег — в адресе и в RPC, история тегов", async () => {
    const { filtersToParams, eventText } = await import("./logic");
    const id = "11111111-1111-4111-8111-111111111111";
    expect(parseTaskFilters({ tag: id })).toEqual({ tag: id });
    expect(parseTaskFilters({ tag: "Казань" })).toEqual({});
    expect(filtersToParams({ tag: id }).tag).toBe(id);
    expect(
      eventText(
        {
          id: 1,
          actor_id: null,
          kind: "tags",
          data: { added: ["Казань"], removed: ["VK"] },
          reason: null,
          created_at: "",
        },
        () => "",
        MSK,
      ),
    ).toBe("добавил(а) теги: #Казань; убрал(а) теги: #VK");
  });
});

test("запоминаются фильтры задач без поиска и дат периода", () => {
  expect(
    rememberedTaskFilters({
      role: "do",
      status: ["new"],
      q: "отчёт",
      deadline: "range",
      dfrom: "2026-12-01",
      dto: "2026-12-31",
      cfrom: "2026-11-01",
      assignee: "x",
      group: "project",
    }),
  ).toEqual({ role: "do", status: ["new"], assignee: "x", group: "project" });
  expect(rememberedTaskFilters({ deadline: "week" })).toEqual({ deadline: "week" });
});

describe("меню карточки и цвет этапа", () => {
  test("копия задачи: люди, чек-листы без отметок, теги, без файлов", async () => {
    const { taskCopyDraft } = await import("./logic");
    const t = {
      title: "Убрать баннер",
      description: [{ type: "paragraph" }],
      deadline: "2026-12-20T15:00:00Z",
      urgent: true,
      requires_review: true,
      result_required: false,
      project_id: "p1",
      members: [
        { user_id: "a", role: "creator" },
        { user_id: "b", role: "assignee" },
        { user_id: "c", role: "coassignee" },
        { user_id: "d", role: "watcher" },
      ],
      checklists: [
        {
          id: "x",
          title: "Шаги",
          items: [{ id: "i", text: "Раз", assignee_id: "c", done_at: "2026-12-01", done_by: "c" }],
        },
      ],
      tags: [{ id: "g1", name: "Сайт", color: null }],
      files: [{ id: "f" }],
    } as unknown as Parameters<typeof taskCopyDraft>[0];
    expect(taskCopyDraft(t, "me")).toEqual({
      title: "Убрать баннер (копия)",
      description: [{ type: "paragraph" }],
      deadline: "2026-12-20T15:00:00Z",
      urgent: true,
      requires_review: true,
      result_required: false,
      assignees: ["b"],
      head: null,
      coassignees: ["c"],
      watchers: ["d"],
      checklists: [{ title: "Шаги", items: [{ text: "Раз", assignee_id: "c" }] }],
      project_id: "p1",
      tags: ["g1"],
    });
    // Без исполнителя — копирующий; длинное название не вылезает за 300.
    const long = { ...t, title: "я".repeat(300), members: [], checklists: [], description: [] };
    const d = taskCopyDraft(long, "me");
    expect(d.assignees).toEqual(["me"]);
    expect(d.title.length).toBe(300);
    expect(d.title.endsWith(" (копия)")).toBe(true);
    expect(d.description).toBeNull();
  });

  test("цвет этапа по ключу", async () => {
    const { stageColorHex, STAGE_COLORS } = await import("./board");
    expect(STAGE_COLORS).toHaveLength(20);
    expect(stageColorHex("green")).toBe("#74cc9a");
    expect(stageColorHex("нет")).toBeNull();
    expect(stageColorHex(null)).toBeNull();
  });
});

describe("фильтры доски в браузере", () => {
  const tz = "Europe/Moscow";
  // Чт 17.12.2026, 12:00 МСК.
  const now = new Date("2026-12-17T09:00:00Z");
  const task = (deadline: string | null, extra: Record<string, unknown> = {}) => ({
    deadline,
    status: "new" as const,
    urgent: false,
    project_id: "p1",
    tags: [{ id: "g1", name: "касса", color: null }],
    members: [
      { user_id: "u-creator", role: "creator" as const },
      { user_id: "u-me", role: "assignee" as const },
      { user_id: "u-co", role: "coassignee" as const },
    ],
    ...extra,
  });
  const m = (t: ReturnType<typeof task>, f: Parameters<typeof matchTaskFilters>[1]) =>
    matchTaskFilters(t as Parameters<typeof matchTaskFilters>[0], f, now, tz);

  test("проект, тег, люди", () => {
    expect(m(task(null), {})).toBe(true);
    expect(m(task(null), { project: "p2" })).toBe(false);
    expect(m(task(null), { tag: "g1" })).toBe(true);
    expect(m(task(null), { tag: "g2" })).toBe(false);
    expect(m(task(null), { creator: "u-creator" })).toBe(true);
    expect(m(task(null), { creator: "u-me" })).toBe(false);
    expect(m(task(null), { assignee: "u-me" })).toBe(true);
    expect(m(task(null), { coassignee: "u-co" })).toBe(true);
    expect(m(task(null), { coassignee: "u-me" })).toBe(false);
    expect(m(task(null), { urgent: true })).toBe(false);
    expect(m(task(null, { urgent: true }), { urgent: true })).toBe(true);
  });

  test("срок — как в базе", () => {
    expect(m(task(null), { deadline: "none" })).toBe(true);
    expect(m(task("2026-12-17T15:00:00Z"), { deadline: "none" })).toBe(false);
    // Вчера — просрочена, но не «сегодня» и не «эта неделя».
    const past = task("2026-12-16T15:00:00Z");
    expect(m(past, { deadline: "overdue" })).toBe(true);
    expect(m(past, { deadline: "week" })).toBe(false);
    expect(m(task("2026-12-16T15:00:00Z", { status: "review" }), { deadline: "overdue" })).toBe(
      false,
    );
    // Сегодня 23:30 МСК = 20:30 UTC.
    expect(m(task("2026-12-17T20:30:00Z"), { deadline: "today" })).toBe(true);
    // Вс 20.12 23:00 МСК — ещё эта неделя, пн 21.12 — уже нет.
    expect(m(task("2026-12-20T20:00:00Z"), { deadline: "week" })).toBe(true);
    expect(m(task("2026-12-20T21:30:00Z"), { deadline: "week" })).toBe(false);
    expect(
      m(task("2026-12-18T10:00:00Z"), {
        deadline: "range",
        dfrom: "2026-12-18",
        dto: "2026-12-18",
      }),
    ).toBe(true);
    expect(m(task(null), { deadline: "range" })).toBe(false);
  });
});

describe("новые комментарии", () => {
  test("новые комментарии — только тому, кто в задаче", () => {
    expect(freshComments({ my_roles: ["watcher"], comments_new: 2 })).toBe(2);
    expect(freshComments({ my_roles: ["creator"], comments_new: 1 })).toBe(1);
    expect(freshComments({ my_roles: ["manager"], comments_new: 5 })).toBe(0);
    expect(freshComments({ my_roles: ["project"], comments_new: 5 })).toBe(0);
  });
});

describe("поле «Статус» карточки", () => {
  const steps = (
    status: "new" | "in_progress" | "review" | "done" | "deferred" | "cancelled",
    my_roles: ("creator" | "assignee" | "coassignee" | "watcher")[],
    requires_review = false,
  ) => {
    const { next, done } = statusSteps({ my_roles, status, requires_review });
    return [next && [next.action, next.status], done && [done.action, done.status]];
  };

  test("стрелка — следующий статус, галочка — готово", () => {
    expect(steps("new", ["assignee"])).toEqual([
      ["start", "in_progress"],
      ["complete", "done"],
    ]);
    expect(steps("deferred", ["assignee"])[0]).toEqual(["start", "in_progress"]);
    expect(steps("in_progress", ["assignee"])[0]).toEqual(["complete", "done"]);
  });

  test("с проверкой: исполнитель сдаёт, постановщик принимает", () => {
    expect(steps("in_progress", ["assignee"], true)).toEqual([
      ["complete", "review"],
      ["complete", "review"],
    ]);
    expect(steps("review", ["creator"], true)).toEqual([
      ["accept", "done"],
      ["accept", "done"],
    ]);
    expect(steps("review", ["assignee"], true)).toEqual([null, null]);
  });

  test("закрытая, соисполнитель, наблюдатель", () => {
    expect(steps("done", ["creator"])).toEqual([null, null]);
    expect(steps("cancelled", ["creator"])).toEqual([null, null]);
    expect(steps("new", ["coassignee"])).toEqual([["start", "in_progress"], null]);
    expect(steps("in_progress", ["coassignee"])).toEqual([null, null]);
    expect(steps("new", ["watcher"])).toEqual([null, null]);
  });
});

describe("хлебные крошки карточки", () => {
  const project = (id: string) => ({ id, title: id }) as NonNullable<TaskFull["project"]>;
  const task = (id: string, p: TaskFull["project"] = null) => ({
    id,
    number: 1,
    title: id,
    project: p,
  });

  test("без проекта и родительской — пусто", () => {
    expect(taskCrumbs({ project: null })).toEqual({ project: null, ancestors: [] });
  });
  test("проект — самой верхней задачи, где он есть; иначе свой", () => {
    const own = project("own");
    const top = project("top");
    expect(taskCrumbs({ project: own, ancestors: [task("a", top), task("b")] }).project).toBe(top);
    expect(taskCrumbs({ project: own, ancestors: [{ hidden: true }, task("b")] }).project).toBe(
      own,
    );
  });
});

describe("пустые поля карточки", () => {
  const task = (over: Partial<TaskFull> = {}): Parameters<typeof emptyTaskFields>[0] => ({
    members: [
      { user_id: "a", role: "creator" },
      { user_id: "b", role: "assignee" },
    ],
    my_roles: ["creator"],
    deadline: null,
    project_id: null,
    tags: [],
    status: "new",
    parent_id: null,
    recurrence_id: null,
    ...over,
  });

  test("постановщику — все пустые, заполненные не сворачиваются", () => {
    expect(emptyTaskFields(task(), true)).toEqual([
      "head",
      "coassignees",
      "watchers",
      "deadline",
      "project",
      "tags",
      "repeat",
    ]);
    const filled = task({
      members: [
        { user_id: "a", role: "creator" },
        { user_id: "b", role: "assignee" },
        { user_id: "c", role: "head" },
        { user_id: "d", role: "coassignee" },
        { user_id: "e", role: "watcher" },
      ],
      deadline: "2026-12-25T15:00:00Z",
      project_id: "p",
      tags: [{ id: "t", name: "касса", color: null }],
      recurrence_id: "r",
    });
    expect(emptyTaskFields(filled, true)).toEqual([]);
  });

  test("поля, которых у человека нет, не считаются", () => {
    const mine = emptyTaskFields(task({ my_roles: ["assignee"] }), false);
    expect(mine).not.toContain("head");
    expect(mine).not.toContain("repeat");
    expect(emptyTaskFields(task({ parent_id: "x" }), true)).not.toContain("repeat");
    expect(emptyTaskFields(task({ status: "done" }), true)).not.toContain("repeat");
  });
});
