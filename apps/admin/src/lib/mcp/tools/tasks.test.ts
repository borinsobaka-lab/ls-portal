import { describe, expect, test } from "bun:test";

import { parseToolArgs, ToolError, type ToolContext, type ToolDef } from "../tool";
import { completeOrder, pageOf, resolveTasks } from "./tasks-shared.server";
import { TASK_TOOLS } from "./tasks.server";

/**
 * Инструменты «Задач» на поддельной базе: что уходит в RPC и что видит агент
 * (правки по аудиту MCP 2026-12-24).
 */

type Call = { fn: string; args: Record<string, unknown> | undefined };
type Handler = (args: Record<string, unknown>) => unknown;

function fakeCtx(handlers: Record<string, Handler>) {
  const calls: Call[] = [];
  const ctx = {
    userId: "00000000-0000-4000-8000-000000000001",
    rights: [],
    connection: { id: "c", name: "тест", sections: ["tasks"], canWrite: true },
    db: {},
    async rpc(fn: string, args?: Record<string, unknown>) {
      calls.push({ fn, args });
      const handler = handlers[fn];
      if (!handler) throw new Error(`неожиданный вызов ${fn}`);
      return handler(args ?? {});
    },
    link: (path: string) => `https://portal.test${path}`,
    people: async () => ({}),
    timeZone: async () => "Europe/Moscow",
  } as unknown as ToolContext;
  return { ctx, calls, of: (fn: string) => calls.filter((c) => c.fn === fn) };
}

const tool = (name: string): ToolDef => {
  const found = TASK_TOOLS.find((t) => t.name === name);
  if (!found) throw new Error(`нет инструмента ${name}`);
  return found;
};

async function run(name: string, args: Record<string, unknown>, ctx: ToolContext) {
  const parsed = parseToolArgs(tool(name), args);
  if (!parsed.ok) throw new Error(parsed.error);
  return (await tool(name).run(parsed.value, ctx)) as Record<string, unknown>;
}

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const refs = (numbers: number[]) =>
  numbers.map((n) => ({ number: n, id: id(n), title: `Задача ${n}` }));
const row = (n: number, patch: Record<string, unknown> = {}) => ({
  id: id(n),
  number: n,
  title: `Задача ${n}`,
  status: "new",
  urgent: false,
  deadline: null,
  created_at: "2026-12-01T10:00:00+00:00",
  completed_at: null,
  members: [],
  my_roles: [],
  tags: [],
  ...patch,
});

describe("общее", () => {
  test("completeOrder: названные — первыми, остальные — в прежнем порядке, чужие и повторы — мимо", () => {
    expect(completeOrder(["c", "a"], ["a", "b", "c", "d"])).toEqual(["c", "a", "b", "d"]);
    expect(completeOrder(["x", "b", "b"], ["a", "b"])).toEqual(["b", "a"]);
    expect(completeOrder([], ["a", "b"])).toEqual(["a", "b"]);
  });

  test("pageOf: страница, всего и есть ли ещё", () => {
    expect(pageOf([1, 2, 3, 4, 5], 0, 2)).toEqual({
      items: [1, 2],
      total: 5,
      has_more: true,
      next_offset: 2,
    });
    expect(pageOf([1, 2, 3], 2, 2)).toMatchObject({ items: [3], has_more: false });
    expect(pageOf([1], 5, 2)).toMatchObject({ items: [], has_more: false, total: 1 });
  });

  test("resolveTasks: один запрос на все номера, невидимые — в missing", async () => {
    const { ctx, calls } = fakeCtx({ task_ids_by_numbers: () => refs([7, 3]) });
    const res = await resolveTasks(ctx, [3, 5, 7, 3]);
    expect(calls).toHaveLength(1);
    expect(calls[0].args).toEqual({ p_numbers: [3, 5, 7] });
    expect(res.found.map((t) => t.number)).toEqual([3, 7]);
    expect(res.missing).toEqual([5]);
  });
});

describe("инструменты «Задач»", () => {
  test("командные инструменты подключены", () => {
    const names = TASK_TOOLS.map((t) => t.name);
    for (const n of ["tasks_recurrences", "tasks_templates", "tasks_bulk", "tasks_transfer"]) {
      expect(names).toContain(n);
    }
    expect(tool("tasks_bulk").destructive).toBe(true);
    expect(tool("tasks_transfer").destructive).toBe(true);
    expect(tool("tasks_project_member_remove").destructive).toBe(true);
    expect(tool("tasks_set_status").destructive).toBe(false);
  });

  test("время — только со смещением", () => {
    const bad = "2026-12-25T10:00:00";
    const good = "2026-12-25T10:00:00+03:00";
    const cases: [string, Record<string, unknown>][] = [
      ["tasks_create", { title: "x", deadline: bad }],
      ["tasks_create", { title: "x", remind_at: bad }],
      ["tasks_update", { number: 1, deadline: bad }],
      ["tasks_bulk", { numbers: [1], deadline: bad }],
      ["tasks_reminder_set", { number: 1, remind_at: bad }],
      ["tasks_comments", { number: 1, before: bad }],
    ];
    for (const [name, args] of cases) {
      expect(parseToolArgs(tool(name), args).ok).toBe(false);
    }
    expect(parseToolArgs(tool("tasks_bulk"), { numbers: [1], deadline: good }).ok).toBe(true);
    expect(parseToolArgs(tool("tasks_bulk"), { numbers: [1], deadline: null }).ok).toBe(true);
  });

  test("tasks_list: вся компания без права — отказ, а не свои задачи", async () => {
    const denied = fakeCtx({ task_is_admin: () => false });
    await expect(run("tasks_list", { scope: "company" }, denied.ctx)).rejects.toBeInstanceOf(
      ToolError,
    );
    expect(denied.of("task_list")).toHaveLength(0);

    const admin = fakeCtx({
      task_is_admin: () => true,
      task_list: () => ({ rows: [], has_more: false }),
    });
    await run("tasks_list", { scope: "company" }, admin.ctx);
    expect((admin.of("task_list")[0].args?.p as { scope: string }).scope).toBe("all");

    const mine = fakeCtx({ task_list: () => ({ rows: [], has_more: false }) });
    await run("tasks_list", {}, mine.ctx);
    expect(mine.of("task_is_admin")).toHaveLength(0);
  });

  test("tasks_create: «Требует проверки» не передано — не отправляется", async () => {
    const f = fakeCtx({ task_create: () => ({ tasks: [{ id: id(1), number: 1 }] }) });
    await run("tasks_create", { title: "Отчёт" }, f.ctx);
    const p = f.of("task_create")[0].args?.p as Record<string, unknown>;
    expect(p.requires_review).toBeUndefined();
    expect(p.urgent).toBeUndefined();
    await run("tasks_create", { title: "Отчёт", requires_review: false }, f.ctx);
    expect((f.of("task_create")[1].args?.p as Record<string, unknown>).requires_review).toBe(false);
  });

  test("tasks_create по шаблону: непереданное — из шаблона, переданное — сильнее", async () => {
    const template = {
      id: id(900),
      task: {
        title: "Открытие клуба",
        description: [{ id: "b1", type: "paragraph", props: {}, content: [], children: [] }],
        assignees: [id(11)],
        mode: "separate",
        head: id(12),
        tags: [id(13)],
        checklists: [{ title: "Шаги", items: [{ text: "Раз" }] }],
        requires_review: true,
        project_id: id(14),
        deadline_days: 0,
        deadline_time: "15:00",
        reminder: { before_minutes: 60 },
        files: [{ path: "new/x/f.pdf", name: "f.pdf" }],
      },
    };
    const f = fakeCtx({
      task_templates_list: () => [template],
      portal_settings_get: () => ({ workday_end: "18:00" }),
      work_calendar_range: () => [],
      task_create: () => ({ tasks: [{ id: id(1), number: 1 }] }),
    });
    await run("tasks_create", { template_id: id(900), assignee_ids: [id(21)] }, f.ctx);
    const p = f.of("task_create")[0].args?.p as Record<string, unknown>;
    expect(p.template_id).toBe(id(900));
    expect(p.title).toBe("Открытие клуба");
    expect(p.assignees).toEqual([id(21)]);
    expect(p.mode).toBe("separate");
    expect(p.head).toBe(id(12));
    expect(p.tags).toEqual([id(13)]);
    expect(p.requires_review).toBe(true);
    expect(p.project_id).toBe(id(14));
    expect(p.description).toEqual(template.task.description);
    expect(p.files).toEqual(template.task.files);
    expect(p.reminder).toEqual({ before_minutes: 60 });
    expect(String(p.deadline)).toMatch(/^\d{4}-\d{2}-\d{2}T12:00:00/); // 15:00 по Москве

    await expect(run("tasks_create", {}, f.ctx)).rejects.toBeInstanceOf(ToolError);
    await expect(run("tasks_create", { template_id: id(901) }, f.ctx)).rejects.toBeInstanceOf(
      ToolError,
    );
  });

  test("tasks_update: без описания — лёгкий поиск и ответ самой правки, без task_get", async () => {
    const f = fakeCtx({
      task_ids_by_numbers: () => refs([5]),
      task_update: () => row(5, { title: "Новое" }),
    });
    const out = await run("tasks_update", { number: 5, title: "Новое" }, f.ctx);
    expect(out.title).toBe("Новое");
    expect(f.of("task_get")).toHaveLength(0);
  });

  test("tasks_update с описанием: слияние с прежним документом", async () => {
    const previous = [
      {
        id: "keep-1",
        type: "paragraph",
        props: { textColor: "red", backgroundColor: "default", textAlignment: "left" },
        content: [{ type: "text", text: "Первый абзац", styles: {} }],
        children: [],
      },
    ];
    const f = fakeCtx({
      task_get: () => row(5, { description: previous }),
      task_update: () => row(5),
    });
    await run("tasks_update", { number: 5, description: "Первый абзац\n\nВторой" }, f.ctx);
    expect(f.of("task_get")).toHaveLength(1);
    const blocks = (f.of("task_update")[0].args?.p as { description: { id: string }[] })
      .description;
    expect(blocks).toHaveLength(2);
    expect(blocks[0].id).toBe("keep-1");
  });

  test("tasks_set_status: статус — из ответа действия", async () => {
    const f = fakeCtx({
      task_ids_by_numbers: () => refs([5]),
      task_set_status: () => row(5, { status: "review" }),
    });
    const out = await run("tasks_set_status", { number: 5, action: "complete" }, f.ctx);
    expect(out.status).toBe("review");
    expect(f.calls.map((c) => c.fn)).toEqual(["task_ids_by_numbers", "task_set_status"]);
  });

  test("tasks_comments: курсор — точное время самого раннего комментария", async () => {
    const exact = "2026-12-20T09:15:07.123456+00:00";
    const f = fakeCtx({
      task_ids_by_numbers: () => refs([5]),
      task_comments: () => ({
        items: [
          { id: id(1), author_id: id(2), body: "а", attachments: [], created_at: exact },
          {
            id: id(3),
            author_id: id(2),
            body: "б",
            attachments: [],
            created_at: "2026-12-20T09:15:07.900000+00:00",
          },
        ],
        has_more: true,
      }),
    });
    const out = await run("tasks_comments", { number: 5 }, f.ctx);
    expect(out.next_before).toBe(exact);
    expect(Object.keys(out).indexOf("has_more")).toBeLessThan(Object.keys(out).indexOf("comments"));
    // Курсор принимается обратно как есть.
    expect(parseToolArgs(tool("tasks_comments"), { number: 5, before: exact }).ok).toBe(true);
    await run("tasks_comments", { number: 5, before: exact }, f.ctx);
    expect(f.of("task_comments")[1].args?.p_before).toBe(exact);
  });

  test("tasks_history: страницы и «есть ещё»", async () => {
    const events = Array.from({ length: 120 }, (_, i) => ({
      id: 1000 - i,
      actor_id: null,
      kind: "created",
      data: {},
      reason: null,
      created_at: "2026-12-20T09:00:00+00:00",
    }));
    const f = fakeCtx({ task_ids_by_numbers: () => refs([5]), task_history: () => events });
    const first = await run("tasks_history", { number: 5 }, f.ctx);
    expect(first.has_more).toBe(true);
    expect(first.next_offset).toBe(50);
    const last = await run("tasks_history", { number: 5, offset: 100, limit: 50 }, f.ctx);
    expect(last.has_more).toBeUndefined();
    expect((last.events as unknown[]).length).toBe(20);
    expect(last.older_not_available).toBeUndefined();
  });

  test("tasks_bulk: номера — одним запросом, без task_get", async () => {
    const numbers = Array.from({ length: 100 }, (_, i) => i + 1);
    const f = fakeCtx({
      task_ids_by_numbers: () => refs(numbers.slice(0, 98)),
      task_bulk: () => ({ ok: 98, failed: [] }),
    });
    const out = await run("tasks_bulk", { numbers, urgent: true }, f.ctx);
    expect(f.calls.map((c) => c.fn)).toEqual(["task_ids_by_numbers", "task_bulk"]);
    expect((f.of("task_bulk")[0].args?.p_tasks as string[]).length).toBe(98);
    expect(out.done).toBe(98);
    expect((out.failed as { number: number }[]).map((x) => x.number)).toEqual([99, 100]);
  });

  test("tasks_recurrence_save: первые задачи — одним запросом; невидимая — отказ", async () => {
    const f = fakeCtx({
      task_ids_by_numbers: () => refs([1, 2]),
      task_recurrence_save: () => id(50),
      task_recurrences_list: () => [],
    });
    const args = {
      task: { title: "Отчёт" },
      schedule: { freq: "daily" },
      first_task_numbers: [1, 2],
    };
    await run("tasks_recurrence_save", args, f.ctx);
    expect(
      (f.of("task_recurrence_save")[0].args?.p as { first_tasks: string[] }).first_tasks,
    ).toEqual([id(1), id(2)]);
    expect(f.of("task_get")).toHaveLength(0);
    await expect(
      run("tasks_recurrence_save", { ...args, first_task_numbers: [1, 9] }, f.ctx),
    ).rejects.toBeInstanceOf(ToolError);
  });

  test("tasks_checklist_save: новый чек-лист с пунктами — одним вызовом базы", async () => {
    const f = fakeCtx({
      task_ids_by_numbers: () => refs([5]),
      task_checklist_create: () => id(70),
      task_get: () => row(5, { checklists: [{ id: id(70), title: "Шаги", items: [] }] }),
    });
    const out = await run(
      "tasks_checklist_save",
      { number: 5, title: "Шаги", items: [{ text: "Раз" }, { text: "Два", assignee_id: id(9) }] },
      f.ctx,
    );
    expect(out.checklist_id).toBe(id(70));
    expect(f.of("task_checklist_create")[0].args).toEqual({
      p_task: id(5),
      p_title: "Шаги",
      p_items: [
        { text: "Раз", assignee_id: null },
        { text: "Два", assignee_id: id(9) },
      ],
    });
    expect(f.of("task_check_item_save")).toHaveLength(0);
  });

  test("tasks_stages_reorder: неполный список дополняется, края не трогаются", async () => {
    const stages = ["in", "a", "b", "c", "done"].map((k, i) => ({
      id: id(i + 1),
      title: k,
      sort_mode: "deadline",
    }));
    const f = fakeCtx({
      task_project_get: () => ({ id: id(100), title: "Проект", stages, members: [] }),
      task_stages_reorder: () => null,
    });
    const out = await run(
      "tasks_stages_reorder",
      { project_id: id(100), stage_ids: [id(4)] },
      f.ctx,
    );
    expect(f.of("task_stages_reorder")[0].args?.p_ids).toEqual([id(4), id(2), id(3)]);
    expect((out.stages as { title: string }[]).map((s) => s.title)).toEqual([
      "in",
      "c",
      "a",
      "b",
      "done",
    ]);
    expect(f.of("task_project_get")).toHaveLength(1);
    await expect(
      run("tasks_stages_reorder", { project_id: id(100), stage_ids: [id(77)] }, f.ctx),
    ).rejects.toBeInstanceOf(ToolError);
  });

  test("tasks_stage_save: упал второй шаг — результат с warning и id нового этапа", async () => {
    const f = fakeCtx({
      task_stage_save: () => id(9),
      task_stage_sort: () => {
        throw new ToolError("Нет прав");
      },
      task_project_get: () => ({ id: id(100), title: "Проект", stages: [], members: [] }),
    });
    const out = await run(
      "tasks_stage_save",
      { project_id: id(100), title: "Новый", cards_order: "created" },
      f.ctx,
    );
    expect(out.stage_id).toBe(id(9));
    expect(String(out.warning)).toContain(id(9));
  });

  test("tasks_stage_save: цвет этапа — своим вызовом, отказ виден", async () => {
    const f = fakeCtx({
      task_stage_color: () => null,
      task_project_get: () => ({
        id: id(100),
        title: "Проект",
        stages: [{ id: id(9), title: "Этап", color: "mint" }],
        members: [],
      }),
    });
    const args = { project_id: id(100), stage_id: id(9), color: "mint" };
    const out = await run("tasks_stage_save", args, f.ctx);
    expect(f.of("task_stage_color")[0].args).toEqual({ p_id: id(9), p_color: "mint" });
    expect((out.stages as { color?: string }[])[0].color).toBe("mint");
    const bad = fakeCtx({
      task_stage_color: () => {
        throw new ToolError("Нет прав");
      },
      task_project_get: () => ({ id: id(100), stages: [{ id: id(9) }], members: [] }),
    });
    await expect(run("tasks_stage_save", args, bad.ctx)).rejects.toBeInstanceOf(ToolError);
  });

  test("tasks_plan_column_save: упал цвет — результат с warning", async () => {
    const f = fakeCtx({
      task_plan_column_save: () => id(9),
      task_plan_column_color: () => {
        throw new ToolError("Неверный цвет");
      },
      task_plan_get: () => ({ columns: [{ id: id(9), title: "Новый" }], cards: [] }),
    });
    const out = await run("tasks_plan_column_save", { title: "Новый", color: "red" }, f.ctx);
    expect(out.column_id).toBe(id(9));
    expect(String(out.warning)).toContain("цвет");
    expect(f.of("task_plan_get")).toHaveLength(1);
  });

  const board = () => ({
    columns: [
      { id: id(201), title: "В планах" },
      { id: id(202), title: "В процессе" },
    ],
    cards: [
      ...Array.from({ length: 45 }, (_, i) => ({
        column_id: null,
        sort_order: i,
        added: false,
        task: row(i + 1),
      })),
      { column_id: id(201), sort_order: 0, added: false, task: row(101) },
      { column_id: id(201), sort_order: 1, added: false, task: row(102) },
      { column_id: null, sort_order: 0, added: false, task: row(300, { status: "done" }) },
    ],
  });

  test("tasks_plan: карточки частями, счётчики и has_more — перед карточками", async () => {
    const f = fakeCtx({ task_plan_get: board });
    const out = await run("tasks_plan", {}, f.ctx);
    const stages = out.stages as Record<string, unknown>[];
    expect(stages.map((s) => s.title)).toEqual(["Входящие", "В планах", "В процессе", "Готово"]);
    expect(stages[0].total).toBe(45);
    expect(stages[0].has_more).toBe(true);
    expect(stages[0].next_offset).toBe(20);
    expect((stages[0].cards as unknown[]).length).toBe(20);
    const keys = Object.keys(stages[0]);
    expect(keys.indexOf("has_more")).toBeLessThan(keys.indexOf("cards"));
    expect(keys.indexOf("total")).toBeLessThan(keys.indexOf("cards"));

    const next = await run("tasks_plan", { stage: "inbox", offset: 40, limit: 20 }, f.ctx);
    const only = next.stages as Record<string, unknown>[];
    expect(only).toHaveLength(1);
    expect((only[0].cards as unknown[]).length).toBe(5);
    expect(only[0].has_more).toBeUndefined();
    await expect(run("tasks_plan", { stage: "nope" }, f.ctx)).rejects.toBeInstanceOf(ToolError);
  });

  test("инструменты «Моего плана» читают доску один раз", async () => {
    const handlers = {
      task_plan_get: board,
      task_plan_place: () => null,
      task_plan_column_delete: () => null,
      task_plan_columns_reorder: () => null,
    };
    const move = fakeCtx(handlers);
    const moved = await run(
      "tasks_plan_move",
      { number: 3, column_id: id(201), before_number: 102 },
      move.ctx,
    );
    expect(move.of("task_plan_get")).toHaveLength(1);
    expect(move.of("task_plan_place")[0].args).toEqual({
      p_column: id(201),
      p_tasks: [id(101), id(3), id(102)],
    });
    expect(moved.stage_order).toEqual([101, 3, 102]);
    expect(moved.position).toBe(2);
    expect(moved.status_note).toBeDefined();

    const del = fakeCtx(handlers);
    const left = await run("tasks_plan_column_delete", { column_id: id(202) }, del.ctx);
    expect(del.of("task_plan_get")).toHaveLength(1);
    expect((left.columns as unknown[]).length).toBe(1);

    const order = fakeCtx(handlers);
    const sorted = await run("tasks_plan_columns_reorder", { column_ids: [id(202)] }, order.ctx);
    expect(order.of("task_plan_get")).toHaveLength(1);
    expect(order.of("task_plan_columns_reorder")[0].args?.p_ids).toEqual([id(202), id(201)]);
    expect((sorted.columns as { title: string }[]).map((c) => c.title)).toEqual([
      "В процессе",
      "В планах",
    ]);
  });

  test("tasks_projects: постранично", async () => {
    const f = fakeCtx({
      task_projects_list: () =>
        Array.from({ length: 70 }, (_, i) => ({
          id: id(i + 1),
          title: `Проект ${i + 1}`,
          kind: "project",
          visibility: "open",
          my_role: null,
          member_count: 1,
          open_count: 0,
          overdue_count: 0,
          archived_at: null,
        })),
    });
    const out = await run("tasks_projects", {}, f.ctx);
    expect((out.projects as unknown[]).length).toBe(50);
    expect(out.has_more).toBe(true);
    expect(out.next_offset).toBe(50);
    const rest = await run("tasks_projects", { offset: 50 }, f.ctx);
    expect((rest.projects as unknown[]).length).toBe(20);
    expect(rest.has_more).toBeUndefined();
  });
});
