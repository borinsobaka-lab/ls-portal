/**
 * Тесты правок раздела «Задачи» перед сдачей
 * (db/migrations/2026-12-09_task_list_done_period.sql): список отдаёт
 * завершённые за последние дни вместе с открытыми (канбан проекта) и
 * завершённые за период, страницы со смещением не теряют и не задваивают
 * строки.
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
});
