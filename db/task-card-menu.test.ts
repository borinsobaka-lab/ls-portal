/**
 * Меню карточки на досках и цвет этапов «Моего плана»
 * (db/migrations/2026-12-18_zzzzzzzzz_task_card_menu_stage_colors.sql):
 * цвет своего этапа — только владельцу доски и из набора; удалить задачу —
 * постановщик (исполнитель и посторонний — нет), подзадача остаётся.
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

type TaskJson = {
  id: string;
  number: number;
  title: string;
  status: string;
  deadline: string | null;
  batch_id: string | null;
  chat_id: string | null;
  my_roles: string[];
  members: { user_id: string; role: string }[];
  checklists?: { id: string; title: string; items: { id: string; text: string; assignee_id: string | null; done_at: string | null }[] }[];
  batch?: { total: number; done: number; overdue: number };
  unseen: boolean;
};

describe.skipIf(!url)("меню карточки и цвет этапов (база)", () => {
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

  test("цвет своего этапа «Моего плана»", async () => {
    await scenario(async (tx) => {
      const { a, b } = await people(tx);
      await as(tx, a);
      const [{ plan }] = await tx`select task_plan_get() as plan`;
      const col = (plan as { columns: { id: string; color: string | null }[] }).columns[0];
      expect(col.color).toBeNull();
      await tx`select task_plan_column_color(${col.id}, 'green')`;
      const [{ plan: p2 }] = await tx`select task_plan_get() as plan`;
      expect((p2 as { columns: { id: string; color: string | null }[] }).columns[0].color).toBe("green");
      expect(await failure(tx, () => tx`select task_plan_column_color(${col.id}, 'azure')`)).toContain(
        "task_plan_column_invalid",
      );
      await tx`select task_plan_column_color(${col.id}, null)`;
      // Чужой этап — нельзя.
      await as(tx, b);
      expect(await failure(tx, () => tx`select task_plan_column_color(${col.id}, 'red')`)).toContain(
        "task_plan_column_not_found",
      );
    });
  });

  test("цвет «Входящих» и «Готово» — свой у каждого", async () => {
    await scenario(async (tx) => {
      const { a, b } = await people(tx);
      const colors = async () => {
        const [{ plan }] = await tx`select task_plan_get() as plan`;
        return (plan as { fixed_colors: Record<string, string> }).fixed_colors;
      };
      await as(tx, a);
      expect(await colors()).toEqual({});
      await tx`select task_plan_stage_color('inbox', 'green')`;
      await tx`select task_plan_stage_color('done', 'blue')`;
      await tx`select task_plan_stage_color('done', 'red')`;
      expect(await colors()).toEqual({ inbox: "green", done: "red" });
      expect(await failure(tx, () => tx`select task_plan_stage_color('review', 'red')`)).toContain(
        "task_plan_column_invalid",
      );
      expect(await failure(tx, () => tx`select task_plan_stage_color('inbox', 'azure')`)).toContain(
        "task_plan_column_invalid",
      );
      await tx`select task_plan_stage_color('inbox', null)`;
      expect(await colors()).toEqual({ done: "red" });
      // У коллеги — свои цвета.
      await as(tx, b);
      expect(await colors()).toEqual({});
      // Таблица браузеру закрыта.
      expect(await failure(tx, () => tx`select * from task_plan_stage_colors`)).toContain(
        "permission denied",
      );
    });
  });

  test("удалить задачу — только постановщик", async () => {
    await scenario(async (tx) => {
      const { a, b, d } = await people(tx);
      await as(tx, a);
      const parent = (await create(tx, { title: "Родительская", assignees: [b] })).tasks[0];
      const child = (await create(tx, { title: "Подзадача", assignees: [b], parent_id: parent.id })).tasks[0];
      await as(tx, b);
      expect(await failure(tx, () => tx`select task_delete(${parent.id})`)).toContain("task_delete_forbidden");
      await as(tx, d);
      expect(await failure(tx, () => tx`select task_delete(${parent.id})`)).toContain("task_not_found");
      await as(tx, a);
      await tx`select task_delete(${parent.id})`;
      await asServer(tx);
      expect((await tx`select 1 from tasks where id = ${parent.id}`).length).toBe(0);
      const [{ parent_id }] = await tx`select parent_id from tasks where id = ${child.id}`;
      expect(parent_id).toBeNull();
      // Уведомления о задаче ушли вместе с ней.
      expect(
        (await tx`select 1 from notif_items where group_key like ${"task:" + parent.id + "%"}`).length,
      ).toBe(0);
    });
  });

  test("руководитель задачи правит, но не удаляет; постановщика нет — удаляет он", async () => {
    await scenario(async (tx) => {
      const { a, b, d } = await people(tx);
      await as(tx, a);
      const t = (await create(tx, { title: "Отчёт", assignees: [b], head: d })).tasks[0];
      const canDelete = async () =>
        (await tx`select task_get(${t.number}::bigint)->>'can_delete' as r`)[0].r;
      expect(await canDelete()).toBe("true");
      await as(tx, d);
      expect(await canDelete()).toBe("false");
      expect(await failure(tx, () => tx`select task_delete(${t.id})`)).toContain(
        "task_delete_forbidden",
      );
      // Постановщик без доступа к порталу — задача не остаётся навсегда.
      await asServer(tx);
      await tx`delete from user_roles where user_id = ${a}`;
      await tx`update portal_users set status = 'blocked' where user_id = ${a}`;
      expect((await tx`select is_portal_user(${a}) as r`)[0].r).toBe(false);
      await as(tx, b);
      expect(await failure(tx, () => tx`select task_delete(${t.id})`)).toContain(
        "task_delete_forbidden",
      );
      await as(tx, d);
      expect(await canDelete()).toBe("true");
      await tx`select task_delete(${t.id})`;
    });
  });
});
