/**
 * Тесты правок раздела «Задачи» перед сдачей
 * (db/migrations/2026-12-09_task_list_done_period.sql): список отдаёт
 * завершённые за последние дни вместе с открытыми (канбан проекта) и
 * завершённые за период, страницы со смещением не теряют и не задваивают
 * строки; отчёт руководителя (2026-12-09_z_task_team_report.sql); массовые
 * действия и передача задач сотрудника (2026-12-09_zz_task_bulk_transfer.sql).
 *
 *   bash db/test/build-schema.sh postgres://postgres@localhost:5432/base40_test
 *   TEST_SCHEMA_DATABASE_URL=postgres://postgres@localhost:5432/base40_test bun test db
 * Без переменной тесты пропускаются. Каждый сценарий откатывается.
 */
import { SQL } from "bun";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

const url = process.env.TEST_SCHEMA_DATABASE_URL;

type Tx = SQL;
class Rollback extends Error {}

type Brief = { id: string; number: number; title: string; status: string; assignee_id: string | null };
type TaskJson = {
  id: string;
  number: number;
  title: string;
  status: string;
  urgent: boolean;
  my_roles: string[];
  parent_id: string | null;
  parent_number: number | null;
  subtasks_total: number;
  subtasks_done: number;
  result_required: boolean;
  has_result: boolean;
  result?: { text: string; by: string; at: string } | null;
  parent?: (Brief & { hidden?: boolean }) | { number: number; hidden: true } | null;
  subtasks?: Brief[];
  source?: { chat_id: string; seq: number } | null;
};

const doc = (text: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });

describe.skipIf(!url)("задачи: правки перед сдачей (база)", () => {
  let db: SQL;

  beforeAll(() => {
    db = new SQL(url!);
  });
  afterAll(async () => {
    await db.close();
  });

  async function scenario(fn: (tx: Tx) => Promise<void>) {
    try {
      await db.begin(async (tx) => {
        await fn(tx as unknown as Tx);
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    }
  }

  async function failure(tx: Tx, run: () => Promise<unknown>): Promise<string | null> {
    await tx`savepoint t`;
    try {
      await run();
      await tx`release savepoint t`;
      return null;
    } catch (e) {
      await tx`rollback to savepoint t`;
      return (e as Error).message;
    }
  }

  let studio: string | null = null;
  async function staff(tx: Tx, name: string): Promise<string> {
    if (!studio) {
      const [{ id }] = await tx`insert into studios (name, format) values ('Тест', 'packages') returning id`;
      studio = id;
    }
    await tx`set local session_replication_role = replica`;
    const [{ id }] =
      await tx`insert into auth.users (email) values (${`u-${crypto.randomUUID()}@example.com`}) returning id`;
    await tx`set local session_replication_role = origin`;
    await tx`insert into user_roles (user_id, studio_id, role) values (${id}, ${studio}, 'admin'::app_role)`;
    await tx`insert into profiles (id, studio_id, full_name, email) values (${id}, ${studio}, ${name}, 'x@example.com')
             on conflict (id) do update set full_name = excluded.full_name`;
    return id as string;
  }

  async function as(tx: Tx, userId: string) {
    await tx`reset role`;
    await tx`select set_config('request.jwt.claim.sub', ${userId}::text, true)`;
    await tx`set local role authenticated`;
  }
  async function asServer(tx: Tx) {
    await tx`reset role`;
    await tx`select set_config('request.jwt.claim.sub', '', true)`;
  }

  async function people(tx: Tx) {
    studio = null;
    const a = await staff(tx, "Анна Постановщик");
    const b = await staff(tx, "Борис Исполнитель");
    const c = await staff(tx, "Вера Соисполнитель");
    const d = await staff(tx, "Глеб Посторонний");
    return { a, b, c, d };
  }

  const create = async (tx: Tx, p: Record<string, unknown>) => {
    const [{ r }] = await tx`select task_create(${p}::jsonb) as r`;
    return r as { tasks: { id: string; number: number }[]; batch_id: string | null };
  };
  const get = async (tx: Tx, n: number) => {
    const [{ r }] = await tx`select task_get(${n}) as r`;
    return r as TaskJson;
  };
  const list = async (tx: Tx, p: Record<string, unknown> = {}) => {
    const [{ r }] = await tx`select task_list(${p}::jsonb) as r`;
    return (r as { rows: TaskJson[] }).rows;
  };


  test("список: завершённые за последние дни и за период", async () => {
    await scenario(async (tx) => {
      const { a, b } = await people(tx);
      await as(tx, a);
      const open = (await create(tx, { title: "Открытая", assignees: [b] })).tasks[0];
      const fresh = (await create(tx, { title: "Закрыта вчера", assignees: [b] })).tasks[0];
      const old = (await create(tx, { title: "Закрыта давно", assignees: [b] })).tasks[0];
      const dropped = (await create(tx, { title: "Отменена", assignees: [b] })).tasks[0];
      await tx`select task_set_status(${fresh.id}, 'complete')`;
      await tx`select task_set_status(${old.id}, 'complete')`;
      await tx`select task_set_status(${dropped.id}, 'cancel')`;
      await asServer(tx);
      await tx`update tasks set completed_at = now() - interval '1 day' where id = ${fresh.id}`;
      await tx`update tasks set completed_at = now() - interval '40 days' where id = ${old.id}`;
      await as(tx, a);
      // По умолчанию — только открытые.
      expect((await list(tx)).map((x) => x.title)).toEqual(["Открытая"]);
      // Канбан: открытые и завершённые за 14 дней, без отменённых и давних.
      expect((await list(tx, { done_days: 14 })).map((x) => x.title).sort()).toEqual([
        "Закрыта вчера",
        "Открытая",
      ]);
      expect((await list(tx, { done_days: 60 })).length).toBe(3);
      // За период: только завершённые в эти дни (день — в поясе человека).
      const day = (shift: number) => new Date(Date.now() + shift * 86_400_000).toISOString().slice(0, 10);
      expect(
        (await list(tx, { completed_from: day(-3), completed_to: day(1) })).map((x) => x.title),
      ).toEqual(["Закрыта вчера"]);
      expect(
        (await list(tx, { completed_from: day(-60), completed_to: day(-10) })).map((x) => x.title),
      ).toEqual(["Закрыта давно"]);
      expect(open.number).toBeGreaterThan(0);
    });
  });

  test("список: страницы со смещением дают все задачи без повторов", async () => {
    await scenario(async (tx) => {
      const { a, b } = await people(tx);
      await as(tx, a);
      for (let i = 0; i < 7; i++) await create(tx, { title: `Задача ${i}`, assignees: [b] });
      const seen = new Set<string>();
      let more = true;
      for (let offset = 0; more; offset += 3) {
        const [{ r }] = await tx`select task_list(${{ limit: 3, offset }}::jsonb) as r`;
        const page = r as { rows: { title: string }[]; has_more: boolean };
        for (const row of page.rows) {
          expect(seen.has(row.title)).toBe(false);
          seen.add(row.title);
        }
        more = page.has_more;
      }
      expect(seen.size).toBe(7);
    });
  });

  test("отчёт руководителя: в срок, переносы, возвраты, только свои подразделения", async () => {
    await scenario(async (tx) => {
      const { a, b, c, d } = await people(tx);
      const [{ id: unit }] = await tx`insert into org_units (name) values ('Маркетинг') returning id`;
      const [{ id: sub }] =
        await tx`insert into org_units (name, parent_id) values ('Таргет', ${unit}) returning id`;
      for (const u of [a, b, c]) await tx`insert into portal_users (user_id) values (${u}) on conflict do nothing`;
      await tx`insert into org_unit_members (unit_id, user_id, member_role) values (${unit}, ${a}, 'head')`;
      await tx`insert into org_unit_members (unit_id, user_id, member_role) values (${unit}, ${b}, 'member')`;
      await tx`insert into org_unit_members (unit_id, user_id, member_role) values (${sub}, ${c}, 'member')`;
      const soon = new Date(Date.now() + 86_400_000).toISOString();
      await as(tx, a);
      const onTime = (await create(tx, { title: "В срок", assignees: [b], deadline: soon })).tasks[0];
      const late = (await create(tx, { title: "Опоздал", assignees: [b], deadline: soon })).tasks[0];
      const reviewed = (
        await create(tx, { title: "С проверкой", assignees: [b], deadline: soon, requires_review: true })
      ).tasks[0];
      await create(tx, { title: "Просрочена", assignees: [c], deadline: soon });
      await create(tx, { title: "Чужая", assignees: [d], deadline: soon });
      // Борис: сдал одну в срок, одну с опозданием; одну вернули с проверки
      // и приняли со второго раза; срок переносил один раз.
      await as(tx, b);
      await tx`select task_set_status(${onTime.id}, 'complete')`;
      await tx`select task_set_status(${late.id}, 'complete')`;
      await tx`select task_set_status(${reviewed.id}, 'complete')`;
      await as(tx, a);
      await tx`select task_set_status(${reviewed.id}, 'return', 'Доделать')`;
      await as(tx, b);
      const later = new Date(Date.now() + 2 * 86_400_000).toISOString();
      await tx`select task_update(${reviewed.id}, ${{ deadline: later }}::jsonb, 'Не успеваю')`;
      await tx`select task_set_status(${reviewed.id}, 'complete')`;
      await as(tx, a);
      await tx`select task_set_status(${reviewed.id}, 'accept')`;
      await asServer(tx);
      await tx`update tasks set deadline = now() - interval '1 hour' where id = ${late.id}`;
      await tx`update tasks set deadline = now() - interval '1 hour' where title = 'Просрочена'`;

      type Report = {
        can_all: boolean;
        all: boolean;
        units: { id: string; name: string }[];
        people: {
          user_id: string;
          units: string[];
          open: number;
          overdue: number;
          closed: number;
          on_time: number;
          late: number;
          moves: number;
          returns: number;
        }[];
      };
      const report = async (p: Record<string, unknown> = {}) => {
        const [{ r }] = await tx`select task_team_report(${p}::jsonb) as r`;
        return r as Report;
      };
      await as(tx, a);
      const r = await report();
      expect(r.can_all).toBe(false);
      expect(r.units.map((u) => u.name)).toEqual(["Маркетинг", "Таргет"]);
      expect(r.people.map((p) => p.user_id).sort()).toEqual([b, c].sort());
      const boris = r.people.find((p) => p.user_id === b)!;
      expect(boris).toMatchObject({ open: 0, closed: 3, on_time: 2, late: 1, moves: 1, returns: 1 });
      expect(boris.units).toEqual([unit]);
      const vera = r.people.find((p) => p.user_id === c)!;
      expect(vera).toMatchObject({ open: 1, overdue: 1, closed: 0 });
      expect(vera.units).toEqual([sub]);
      // Вне периода закрытых нет, «сейчас» — то же.
      const past = await report({ from: "2020-01-01", to: "2020-01-31" });
      expect(past.people.find((p) => p.user_id === b)).toMatchObject({ closed: 0, moves: 0, returns: 0 });
      expect(past.people.find((p) => p.user_id === c)).toMatchObject({ open: 1, overdue: 1 });
      expect(await failure(tx, () => report({ from: "2020-01-01", to: "2022-01-01" }))).toContain(
        "task_report_period",
      );
      // Не руководитель — пусто; «вся компания» без права не действует.
      await as(tx, b);
      const none = await report({ all: true });
      expect(none.all).toBe(false);
      expect(none.people).toEqual([]);
      const [{ c: counters }] = await tx`select task_counters() as c`;
      expect((counters as { leader: boolean }).leader).toBe(false);
      await as(tx, a);
      const [{ c: lead }] = await tx`select task_counters() as c`;
      expect((lead as { leader: boolean }).leader).toBe(true);
    });
  });

  test("массовые действия: права — как у одной задачи, неудачные — в отчёте", async () => {
    await scenario(async (tx) => {
      const { a, b, c, d } = await people(tx);
      await as(tx, a);
      const t1 = (await create(tx, { title: "Первая", assignees: [b] })).tasks[0];
      const t2 = (await create(tx, { title: "Вторая", assignees: [b] })).tasks[0];
      await as(tx, d);
      const foreign = (await create(tx, { title: "Чужая", assignees: [d] })).tasks[0];
      type Bulk = { ok: number; failed: { number: number | null; title: string | null; error: string }[] };
      const bulk = async (ids: string[], p: Record<string, unknown>, reason: string | null = null) => {
        const [{ r }] = await tx`select task_bulk(${ids}::uuid[], ${p}::jsonb, ${reason}) as r`;
        return r as Bulk;
      };
      // Постановщик: исполнитель, срок и срочность — двум своим; чужая — мимо, без названия.
      await as(tx, a);
      const deadline = new Date(Date.now() + 3 * 86_400_000).toISOString();
      const r1 = await bulk([t1.id, t2.id, foreign.id], { assignee: c, deadline, urgent: true });
      expect(r1.ok).toBe(2);
      expect(r1.failed).toEqual([{ number: null, title: null, error: "task_not_found" }]);
      for (const t of [t1, t2]) {
        const [{ r }] = await tx`select task_get(${t.number}) as r`;
        const j = r as { urgent: boolean; deadline: string; members: { user_id: string; role: string }[] };
        expect(j.urgent).toBe(true);
        expect(new Date(j.deadline).toISOString()).toBe(deadline);
        expect(j.members.find((m) => m.role === "assignee")?.user_id).toBe(c);
      }
      // Исполнитель переносит срок — только с причиной; срочность ему не дана.
      await as(tx, c);
      const later = new Date(Date.now() + 5 * 86_400_000).toISOString();
      const r2 = await bulk([t1.id, t2.id], { deadline: later });
      expect(r2.ok).toBe(0);
      expect(r2.failed.map((f) => [f.title, f.error])).toEqual([
        ["Первая", "task_reason_required"],
        ["Вторая", "task_reason_required"],
      ]);
      expect((await bulk([t1.id, t2.id], { deadline: later }, "Жду макет")).ok).toBe(2);
      expect((await bulk([t1.id], { urgent: false })).failed[0].error).toBe("task_forbidden");
      // Статус: исполнитель завершает, отменить не может.
      expect((await bulk([t1.id], { status: "complete" })).ok).toBe(1);
      expect((await bulk([t2.id], { status: "cancel" })).failed[0].error).toBe("task_status_forbidden");
      expect(await failure(tx, () => bulk([t1.id], { status: "accept" }))).toContain("task_bulk_invalid");
      expect(await failure(tx, () => bulk([t1.id], { title: "Взлом" }))).toContain("task_bulk_invalid");
    });
  });

  test("передача задач сотрудника: роли, пункты чек-листов, права, бывшие сотрудники", async () => {
    await scenario(async (tx) => {
      const { a, b, c, d } = await people(tx);
      const [{ id: unit }] = await tx`insert into org_units (name) values ('Маркетинг') returning id`;
      for (const u of [a, b]) await tx`insert into portal_users (user_id) values (${u}) on conflict do nothing`;
      await tx`insert into org_unit_members (unit_id, user_id, member_role) values (${unit}, ${a}, 'head')`;
      await tx`insert into org_unit_members (unit_id, user_id, member_role) values (${unit}, ${b}, 'member')`;
      await as(tx, d);
      const doing = (
        await create(tx, {
          title: "Борис делает",
          assignees: [b],
          checklists: [{ title: "Шаги", items: [{ text: "Позвонить", assignee_id: b }] }],
        })
      ).tasks[0];
      const helping = (await create(tx, { title: "Борис помогает", assignees: [d], coassignees: [b] })).tasks[0];
      const closed = (await create(tx, { title: "Закрытая", assignees: [b] })).tasks[0];
      await tx`select task_set_status(${closed.id}, 'complete')`;
      await as(tx, b);
      const set = (await create(tx, { title: "Борис поставил", assignees: [d] })).tasks[0];

      // Таблицы закрыты браузеру — читаем сервером и возвращаемся к человеку.
      let who = d;
      const me = async (u: string) => {
        who = u;
        await as(tx, u);
      };
      const server = async <T>(run: () => Promise<T>): Promise<T> => {
        await asServer(tx);
        const out = await run();
        await as(tx, who);
        return out;
      };
      const members = (id: string) =>
        server(async () => {
          const rows = await tx`select user_id, role from task_members where task_id = ${id}`;
          return rows.map((m: { user_id: string; role: string }) => `${m.role}:${m.user_id}`).sort();
        });
      // Посторонний и сам сотрудник — нельзя; руководитель — можно.
      await me(d);
      expect(await failure(tx, () => tx`select task_transfer_preview(${b})`)).toContain("task_transfer_forbidden");
      await me(b);
      expect(
        await failure(tx, () => tx`select task_transfer_all(${b}, ${c}, array['assignee'])`),
      ).toContain("task_transfer_forbidden");
      await me(a);
      const [{ r: preview }] = await tx`select task_transfer_preview(${b}) as r`;
      expect(preview).toEqual({ assignee: 1, creator: 1, coassignee: 1, head: 0 });
      expect(
        await failure(tx, () => tx`select task_transfer_all(${b}, ${b}, array['assignee'])`),
      ).toContain("task_bad_assignee");
      expect(
        await failure(tx, () => tx`select task_transfer_all(${b}, ${c}, array['watcher'])`),
      ).toContain("task_transfer_invalid");

      // Только «исполнитель»: остальное остаётся за Борисом.
      const [{ r: first }] = await tx`select task_transfer_all(${b}, ${c}, array['assignee']) as r`;
      expect(first).toEqual({ assignee: 1, creator: 0, coassignee: 0, head: 0 });
      expect(await members(doing.id)).toEqual([`assignee:${c}`, `creator:${d}`].sort());
      const [{ assignee_id }] = await server(
        () => tx`select assignee_id from task_checklist_items where task_id = ${doing.id}`,
      );
      expect(assignee_id).toBe(c);
      expect(await members(closed.id)).toContain(`assignee:${b}`);
      const [{ n }] = await server(
        () =>
          tx`select count(*)::int as n from notif_items where user_id = ${c} and title = 'Вам передали задачи'`,
      );
      expect(n).toBe(1);

      // Остальные роли.
      const [{ r: rest }] =
        await tx`select task_transfer_all(${b}, ${c}, array['creator', 'coassignee']) as r`;
      expect(rest).toEqual({ assignee: 0, creator: 1, coassignee: 1, head: 0 });
      expect(await members(set.id)).toEqual([`assignee:${d}`, `creator:${c}`].sort());
      expect(await members(helping.id)).toEqual([`assignee:${d}`, `coassignee:${c}`, `creator:${d}`].sort());
      const hist = await server(
        () => tx`select kind, reason from task_events where task_id = ${set.id} and kind = 'creator'`,
      );
      expect(hist.map((e: { reason: string }) => e.reason)).toEqual(["Передача задач сотрудника"]);
      // Новый постановщик правит задачу.
      await me(c);
      await tx`select task_update(${set.id}, ${{ urgent: true }}::jsonb)`;

      // Бывший сотрудник с открытыми задачами — в списке у «Администратора задач».
      await asServer(tx);
      await tx`insert into access_user_rights (user_id, rights, portal) values (${a}, array['tasks.admin'], true)
               on conflict (user_id) do update set rights = array['tasks.admin'], portal = true`;
      await tx`delete from user_roles where user_id = ${d}`;
      await as(tx, a);
      const [{ r: sources }] = await tx`select task_transfer_sources() as r`;
      expect((sources as { user_id: string }[]).map((x) => x.user_id)).toContain(d);
      const [{ r: gone }] = await tx`select task_transfer_all(${d}, ${c}, array['assignee', 'creator']) as r`;
      expect((gone as { assignee: number }).assignee).toBeGreaterThan(0);
    });
  });
});
