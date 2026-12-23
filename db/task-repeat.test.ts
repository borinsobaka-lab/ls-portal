/**
 * Повтор из формы задачи и своя аватарка
 * (db/migrations/2026-12-24_zz_task_repeat_avatars.sql).
 *
 *   TEST_SCHEMA_DATABASE_URL=postgres://postgres@localhost:5432/base40_test bun test db
 * Без переменной тесты пропускаются. Каждый сценарий откатывается.
 */
import { SQL } from "bun";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

const url = process.env.TEST_SCHEMA_DATABASE_URL;

type Tx = SQL;
class Rollback extends Error {}

describe.skipIf(!url)("повтор из формы задачи и своя аватарка (база)", () => {
  let db: SQL;
  let studio: string | null = null;

  beforeAll(() => {
    db = new SQL(url!);
  });
  afterAll(async () => {
    await db.close();
  });

  async function scenario(fn: (tx: Tx) => Promise<void>) {
    studio = null;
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

  async function staff(tx: Tx, name: string): Promise<string> {
    if (!studio) {
      const [{ id }] =
        await tx`insert into studios (name, format) values ('Тест', 'packages') returning id`;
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

  test("поставленная задача — первая в расписании, следующая — не сегодня", async () => {
    await scenario(async (tx) => {
      const a = await staff(tx, "А");
      const b = await staff(tx, "Б");
      const make = async (assignee: string) => {
        const [{ r }] =
          await tx`select task_create(${{ title: "Касса", assignees: [assignee] }}::jsonb) as r`;
        return (r.tasks ?? r)[0].id as string;
      };
      const save = (first: string[], rule: object) =>
        tx`select task_recurrence_save(null, ${{
          task: { title: "Касса", assignees: [b] },
          rule,
          at_time: "23:59",
          first_tasks: first,
        }}::jsonb) as id`;
      await as(tx, a);
      const mine = await make(b);
      await as(tx, b);
      const alien = await make(a);
      // Исполнитель — не постановщик: чужую задачу повторять нельзя.
      expect(await failure(tx, () => save([mine], { freq: "daily" }))).toContain(
        "recurrence_forbidden",
      );
      await as(tx, a);
      expect(await failure(tx, () => save([mine, alien], { freq: "daily" }))).toContain(
        "recurrence_forbidden",
      );
      const [{ id }] = await save([mine], { freq: "daily" });
      await asServer(tx);
      const [r] = await tx`select r.last_task_id, t.recurrence_id,
          (r.next_run_at at time zone r.tz)::date - (now() at time zone r.tz)::date as days
        from task_recurrences r join tasks t on t.id = r.last_task_id where r.id = ${id}`;
      expect(r).toMatchObject({ last_task_id: mine, recurrence_id: id, days: 1 });
      await as(tx, a);
      // Уже регулярная — второй раз нельзя.
      expect(await failure(tx, () => save([mine], { freq: "daily" }))).toContain(
        "recurrence_forbidden",
      );
    });
  });

  test("после закрытия: ждёт закрытия первой, и после правки расписания", async () => {
    await scenario(async (tx) => {
      const a = await staff(tx, "А");
      await as(tx, a);
      const [{ r: made }] =
        await tx`select task_create(${{ title: "Отчёт", assignees: [a] }}::jsonb) as r`;
      const task = (made.tasks ?? made)[0].id as string;
      const p = {
        task: { title: "Отчёт" },
        rule: { freq: "after_close", after_days: 2 },
        at_time: "09:00",
      };
      const [{ id }] =
        await tx`select task_recurrence_save(null, ${{ ...p, first_tasks: [task] }}::jsonb) as id`;
      const next = async () =>
        (await tx`select next_run_at from task_recurrences where id = ${id}`)[0].next_run_at;
      await asServer(tx);
      expect(await next()).toBeNull();
      await as(tx, a);
      await tx`select task_recurrence_save(${id}, ${p}::jsonb)`;
      await asServer(tx);
      expect(await next()).toBeNull();
      await tx`update tasks set status = 'done', completed_at = '2030-03-06T12:00:00Z' where id = ${task}`;
      await tx`select task_recurrence_tick('2030-03-06T13:00:00Z')`;
      expect(new Date(await next()).toISOString()).toBe("2030-03-08T06:00:00.000Z");
    });
  });

  test("аватарку в общую папку кладёт и человек портала без клуба", async () => {
    const [{ c }] = await db`select with_check as c from pg_policies
      where policyname = 'avatars staff folder insert'`;
    expect(c).toContain("is_portal_user");
  });
});
