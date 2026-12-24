/**
 * «Руководитель задачи» (db/migrations/2026-12-24_zzzzzzzzzzzz_task_head.sql):
 * права постановщика, уведомления о постановке и статусах, вкладка
 * «Руковожу», счётчик проверки, передача задач.
 *
 *   bash db/test/build-schema.sh postgres://postgres@localhost:5432/base40_test
 *   TEST_SCHEMA_DATABASE_URL=postgres://postgres@localhost:5432/base40_test bun test db
 * Без переменной тесты пропускаются. Каждый сценарий откатывается.
 */
import { SQL } from "bun";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

const url = process.env.TEST_SCHEMA_DATABASE_URL;

type Tx = SQL;
type Json = Record<string, unknown>;
class Rollback extends Error {}

describe.skipIf(!url)("руководитель задачи (база)", () => {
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

  /** Ошибка запроса: «текст | detail»; null — прошло. */
  async function failure(tx: Tx, run: () => Promise<unknown>): Promise<string | null> {
    await tx`savepoint t`;
    try {
      await run();
      await tx`release savepoint t`;
      return null;
    } catch (e) {
      await tx`rollback to savepoint t`;
      return `${(e as Error).message} | ${(e as { detail?: string }).detail ?? ""}`;
    }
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
  const json = (v: unknown) => JSON.stringify(v);

  async function person(tx: Tx, name: string): Promise<string> {
    await tx`set local session_replication_role = replica`;
    const [{ id }] =
      await tx`insert into auth.users (email) values (${`u-${crypto.randomUUID()}@example.com`}) returning id`;
    await tx`set local session_replication_role = origin`;
    const [{ id: studio }] =
      await tx`with s as (select id from studios where name = 'Т Клуб'), n as (
        insert into studios (name, format) select 'Т Клуб', 'packages' where not exists (select 1 from s) returning id)
      select id from s union all select id from n`;
    await tx`insert into profiles (id, studio_id, full_name, email, phone) values (${id}, ${studio}, ${name}, 'x@example.com', '+7 900')
             on conflict (id) do update set full_name = excluded.full_name, phone = excluded.phone`;
    await tx`insert into portal_users (user_id) values (${id}) on conflict do nothing`;
    return id as string;
  }

  type Task = {
    id: string;
    status: string;
    my_roles: string[];
    members: { user_id: string; role: string }[];
  };

  async function world(tx: Tx) {
    const boss = await person(tx, "Анна Постановщик");
    const head = await person(tx, "Глеб Руководитель");
    const doer = await person(tx, "Борис Исполнитель");
    const other = await person(tx, "Вера Другая");
    await tx`insert into user_roles (user_id, studio_id, role)
             select p.id, p.studio_id, 'admin'::app_role from profiles p where p.id in (${boss}, ${head}, ${doer}, ${other})`;
    return { boss, head, doer, other };
  }
  const create = async (tx: Tx, p: Json) => {
    const [{ r }] =
      await tx`select task_create(${json({ title: "Отчёт", ...p })}::text::jsonb) as r`;
    return (r as { tasks: { id: string }[] }).tasks.map((t) => t.id);
  };
  const roles = async (tx: Tx, id: string) => {
    await asServer(tx);
    const rows = await tx`select user_id, role from task_members where task_id = ${id}`;
    return new Set(rows.map((r: { user_id: string; role: string }) => `${r.user_id}:${r.role}`));
  };
  /** Новые уведомления человека (заголовки), прежние убираются. */
  const news = async (tx: Tx, user: string) => {
    await asServer(tx);
    const rows = await tx`delete from notif_items where user_id = ${user} returning kind, title`;
    return rows.map((r: { kind: string; title: string }) => `${r.kind}: ${r.title}`).sort();
  };
  const act = async (
    tx: Tx,
    user: string,
    id: string,
    action: string,
    comment: string | null = null,
  ) => {
    await as(tx, user);
    await tx`select task_set_status(${id}, ${action}, ${comment})`;
  };

  test("поставить: руководитель узнаёт и правит как постановщик", async () => {
    await scenario(async (tx) => {
      const w = await world(tx);
      await as(tx, w.boss);
      const [id] = await create(tx, {
        assignees: [w.doer],
        head: w.head,
        coassignees: [w.head, w.other],
        watchers: [w.head],
        requires_review: true,
      });
      expect(await roles(tx, id)).toEqual(
        new Set([
          `${w.boss}:creator`,
          `${w.head}:head`,
          `${w.doer}:assignee`,
          `${w.other}:coassignee`,
        ]),
      );
      expect(await news(tx, w.head)).toEqual(["task.assigned: Вы руководитель задачи"]);
      expect(await news(tx, w.doer)).toEqual(["task.assigned: Вам поставили задачу"]);

      await as(tx, w.head);
      await tx`select task_update(${id}, ${json({ title: "Отчёт за год" })}::text::jsonb)`;
      expect(
        (
          await tx`select title from task_list() l, jsonb_to_recordset(l->'rows') as x(title text)`
        )[0].title,
      ).toBe("Отчёт за год");
      await as(tx, w.other);
      expect(await failure(tx, () => tx`select task_set_head(${id}, null)`)).toContain(
        "task_forbidden",
      );
    });
  });

  test("статусы: и руководителю, и исполнителю; без руководителя — как раньше", async () => {
    await scenario(async (tx) => {
      const w = await world(tx);
      await as(tx, w.boss);
      const [id] = await create(tx, { assignees: [w.doer], head: w.head, requires_review: true });
      const [plain] = await create(tx, { assignees: [w.doer] });
      for (const u of [w.boss, w.head, w.doer]) await news(tx, u);

      await act(tx, w.doer, id, "start");
      expect(await news(tx, w.head)).toEqual(["task.status: Задачу взяли в работу"]);
      expect(await news(tx, w.boss)).toEqual([]);
      expect(await news(tx, w.doer)).toEqual([]);

      await act(tx, w.doer, id, "complete");
      expect(await news(tx, w.head)).toEqual(["task.review: Задача ждёт проверки"]);
      expect(await news(tx, w.boss)).toEqual(["task.review: Задача ждёт проверки"]);

      await as(tx, w.head);
      const [{ c }] = await tx`select task_counters() as c`;
      expect([c.review, c.review_own, c.review_lead]).toEqual([1, 0, 1]);
      const lead = async () =>
        (await tx`select task_list('{"role":"lead"}'::jsonb) as l`)[0].l.rows.map(
          (t: Task) => t.id,
        );
      expect(await lead()).toEqual([id]);
      const [{ r }] = await tx`select task_update(${id}, '{}'::jsonb) as r`;
      expect((r as Task).my_roles).toEqual(["head", "manager"]);

      await act(tx, w.head, id, "return", "Нет цифр");
      expect(await news(tx, w.doer)).toEqual(["task.returned: Задачу вернули на доработку"]);
      await act(tx, w.doer, id, "complete");
      await news(tx, w.boss);
      await act(tx, w.head, id, "accept");
      expect(await news(tx, w.doer)).toEqual(["task.accepted: Задача принята"]);
      expect(await news(tx, w.boss)).toEqual(["task.accepted: Задача принята"]);
      await act(tx, w.boss, id, "reopen");
      expect(await news(tx, w.doer)).toEqual(["task.status: Задачу возобновили"]);

      // Без руководителя «взяли в работу» и «отменили» по-прежнему без уведомлений.
      await act(tx, w.doer, plain, "start");
      await act(tx, w.boss, plain, "cancel");
      expect(await news(tx, w.boss)).toEqual([]);
      expect(await news(tx, w.doer)).toEqual([]);
      await as(tx, w.boss);
      expect(await lead()).toEqual([]);
    });
  });

  test("постановщик и руководитель — один человек: одно уведомление", async () => {
    await scenario(async (tx) => {
      const w = await world(tx);
      await as(tx, w.boss);
      const [id] = await create(tx, { assignees: [w.doer], head: w.boss, requires_review: true });
      await act(tx, w.doer, id, "complete");
      await asServer(tx);
      const rows = await tx`select count from notif_items where user_id = ${w.boss}`;
      expect(rows.map((r: { count: number }) => r.count)).toEqual([1]);
    });
  });

  test("сменить руководителя; состав его не теряет; стал исполнителем — уже не руководитель", async () => {
    await scenario(async (tx) => {
      const w = await world(tx);
      await as(tx, w.boss);
      const [id] = await create(tx, { assignees: [w.doer], coassignees: [w.head] });
      await tx`select task_set_head(${id}, ${w.head})`;
      expect(await roles(tx, id)).toEqual(
        new Set([`${w.boss}:creator`, `${w.head}:head`, `${w.doer}:assignee`]),
      );

      // Прежний вызов состава (без руководителя) его оставляет.
      await as(tx, w.boss);
      await tx`select task_set_members(${id}, ${w.doer}, ${`{${w.other}}`}::uuid[], ${`{${w.head}}`}::uuid[])`;
      expect(await roles(tx, id)).toEqual(
        new Set([
          `${w.boss}:creator`,
          `${w.head}:head`,
          `${w.doer}:assignee`,
          `${w.other}:coassignee`,
        ]),
      );
      await as(tx, w.boss);
      expect(await failure(tx, () => tx`select task_set_head(${id}, ${w.doer})`)).toContain(
        "task_bad_head",
      );
      await tx`select task_set_members(${id}, ${w.head}, '{}', '{}')`;
      expect(await roles(tx, id)).toEqual(new Set([`${w.boss}:creator`, `${w.head}:assignee`]));
    });
  });

  test("отдельная каждому: у задачи самого руководителя руководителя нет", async () => {
    await scenario(async (tx) => {
      const w = await world(tx);
      await as(tx, w.boss);
      const [one, two] = await create(tx, {
        assignees: [w.head, w.doer],
        head: w.head,
        mode: "separate",
      });
      expect(await roles(tx, one)).toEqual(new Set([`${w.boss}:creator`, `${w.head}:assignee`]));
      expect(await roles(tx, two)).toEqual(
        new Set([`${w.boss}:creator`, `${w.head}:head`, `${w.doer}:assignee`]),
      );
    });
  });

  test("просрочена — и руководителю; передача задач уносит и эту роль", async () => {
    await scenario(async (tx) => {
      const w = await world(tx);
      await as(tx, w.boss);
      const [id] = await create(tx, { assignees: [w.doer], head: w.head });
      await asServer(tx);
      await tx`update tasks set deadline = now() - interval '1 minute' where id = ${id}`;
      await news(tx, w.head);
      await tx`select task_tick()`;
      expect(await news(tx, w.head)).toContain("task.overdue: Задача просрочена");

      await tx`insert into access_user_rights (user_id, portal, rights) values (${w.boss}, true, '{tasks.admin}')
               on conflict (user_id) do update set portal = true, rights = '{tasks.admin}'`;
      await as(tx, w.boss);
      expect((await tx`select task_transfer_preview(${w.head}) as p`)[0].p.head).toBe(1);
      const [{ r }] = await tx`select task_transfer_all(${w.head}, ${w.other}, '{head}') as r`;
      expect(r.head).toBe(1);
      expect(await roles(tx, id)).toEqual(
        new Set([`${w.boss}:creator`, `${w.other}:head`, `${w.doer}:assignee`]),
      );
    });
  });
});
