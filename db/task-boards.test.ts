/**
 * Тесты досок задач (db/migrations/2026-12-17_zzzzzzzzz_task_boards.sql):
 * «Входящие» и «Готово» по краям проекта, новый этап — перед «Готово»,
 * завершённая задача — в «Готово», сортировка этапа, значки карточки
 * (описание, новые комментарии).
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

describe.skipIf(!url)("доски задач (база)", () => {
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
  const notifs = async (tx: Tx, user: string) => {
    await asServer(tx);
    return (await tx`select kind, title from notif_items where user_id = ${user} order by created_at`) as {
      kind: string;
      title: string;
    }[];
  };

  const project = async (tx: Tx, p: Record<string, unknown>) => {
    const [{ id }] = await tx`select task_project_save(null, ${p}::jsonb) as id`;
    return id as string;
  };
  const projectGet = async (tx: Tx, id: string) => {
    const [{ r }] = await tx`select task_project_get(${id}) as r`;
    return r as {
      my_role: string | null;
      chat_id: string;
      members: { user_id: string; role: string; source: string }[];
      stages: { id: string; title: string; sort_mode: string; color: string | null }[];
    };
  };

  const titles = async (tx: Tx, pr: string) => (await projectGet(tx, pr)).stages.map((s) => s.title);

  test("этапы: «Входящие» и «Готово» по краям, новый — перед «Готово»", async () => {
    await scenario(async (tx) => {
      const { a, b } = await people(tx);
      await as(tx, a);
      const pr = await project(tx, { title: "Казань", members: [b] });
      let info = await projectGet(tx, pr);
      const [inbox, , , , done] = info.stages.map((s) => s.id);
      await tx`select task_stage_save(${pr}, null, 'Ждём ответа')`;
      expect((await titles(tx, pr)).slice(-2)).toEqual(["Ждём ответа", "Готово"]);
      // Крайние не удалить, не переименовать, не сдвинуть.
      expect(await failure(tx, () => tx`select task_stage_delete(${inbox})`)).toContain("stage_fixed");
      expect(await failure(tx, () => tx`select task_stage_delete(${done})`)).toContain("stage_fixed");
      expect(await failure(tx, () => tx`select task_stage_save(${pr}, ${done}, 'Сделано')`)).toContain(
        "stage_fixed",
      );
      info = await projectGet(tx, pr);
      const ids = info.stages.map((s) => s.id).reverse();
      await tx`select task_stages_reorder(${pr}, ${ids}::uuid[])`;
      const after = await titles(tx, pr);
      expect(after[0]).toBe("Входящие");
      expect(after[after.length - 1]).toBe("Готово");
      expect(after.slice(1, -1)).toEqual(["Ждём ответа", "В процессе", "Запланировано", "В планах нужно сделать"]);
      // Сортировка этапа — ведущим проекта.
      await tx`select task_stage_sort(${inbox}, 'created')`;
      expect((await projectGet(tx, pr)).stages[0].sort_mode).toBe("created");
      expect(await failure(tx, () => tx`select task_stage_sort(${inbox}, 'title')`)).toContain(
        "stage_sort_invalid",
      );
      await as(tx, b);
      expect(await failure(tx, () => tx`select task_stage_sort(${inbox}, 'deadline')`)).toContain(
        "project_forbidden",
      );
    });
  });

  test("цвет этапа: ведущий, из палитры, кроме «Входящих» и «Готово»", async () => {
    await scenario(async (tx) => {
      const { a, b } = await people(tx);
      await as(tx, a);
      const pr = await project(tx, { title: "Казань", members: [b] });
      const ids = (await projectGet(tx, pr)).stages.map((s) => s.id);
      const color = async () => (await projectGet(tx, pr)).stages[1].color;
      expect(await color()).toBeNull();
      await tx`select task_stage_color(${ids[1]}, 'mint')`;
      expect(await color()).toBe("mint");
      expect(await failure(tx, () => tx`select task_stage_color(${ids[1]}, 'azure')`)).toContain(
        "stage_color_invalid",
      );
      for (const edge of [ids[0], ids[ids.length - 1]])
        expect(await failure(tx, () => tx`select task_stage_color(${edge}, 'red')`)).toContain("stage_fixed");
      await as(tx, b);
      expect(await failure(tx, () => tx`select task_stage_color(${ids[1]}, 'red')`)).toContain(
        "project_forbidden",
      );
      await as(tx, a);
      await tx`select task_stage_color(${ids[1]}, null)`;
      expect(await color()).toBeNull();
    });
  });

  test("завершённая задача — в «Готово»; значки описания и новых комментариев", async () => {
    await scenario(async (tx) => {
      const { a, b } = await people(tx);
      await as(tx, a);
      const pr = await project(tx, { title: "Казань", members: [b] });
      const info = await projectGet(tx, pr);
      const t = (await create(tx, { title: "Афиша", assignees: [b], project_id: pr })).tasks[0];
      let row = (await get(tx, t.number)) as unknown as {
        stage_id: string;
        has_description: boolean;
        comments_new: number;
      };
      expect(row.stage_id).toBe(info.stages[0].id);
      expect(row.has_description).toBe(false);
      await tx`select task_comment_add(${t.id}, 'Посмотри макет')`;
      // Сценарий — одна транзакция: «открыл» (now()) иначе раньше комментария (clock_timestamp()).
      await asServer(tx);
      await tx`update task_comments set created_at = now() - interval '1 minute' where task_id = ${t.id}`;

      await as(tx, b);
      // Список (не карточка) — новый комментарий виден значком.
      let rows = (await list(tx, { project: pr })) as unknown as { comments_new: number }[];
      expect(rows[0].comments_new).toBe(1);
      await get(tx, t.number); // открыл задачу — прочитал
      rows = (await list(tx, { project: pr })) as unknown as { comments_new: number }[];
      expect(rows[0].comments_new).toBe(0);
      await tx`select task_set_status(${t.id}, 'complete')`;
      row = (await get(tx, t.number)) as unknown as typeof row;
      expect(row.stage_id).toBe(info.stages[info.stages.length - 1].id);
    });
  });
});
