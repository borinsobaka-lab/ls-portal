/**
 * Сортировка списка задач по столбцу
 * (db/migrations/2026-12-24_zzzzzzzzzz_task_list_sort.sql): название,
 * исполнитель, постановщик, статус, срок — в обе стороны, пустые в конце,
 * прежний порядок без `dir` — как был, страницы со смещением не теряют строк.
 *
 *   TEST_SCHEMA_DATABASE_URL=postgres://postgres@localhost:5432/base40_test bun test db
 * Без переменной тесты пропускаются. Каждый сценарий откатывается.
 */
import { SQL } from "bun";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

const url = process.env.TEST_SCHEMA_DATABASE_URL;

type Tx = SQL;
class Rollback extends Error {}

describe.skipIf(!url)("задачи: сортировка по столбцу (база)", () => {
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

  const create = async (tx: Tx, p: Record<string, unknown>) => {
    const [{ r }] = await tx`select task_create(${p}::jsonb) as r`;
    return r as { tasks: { id: string; number: number }[]; batch_id: string | null };
  };
  const list = async (tx: Tx, p: Record<string, unknown> = {}) => {
    const [{ r }] = await tx`select task_list(${p}::jsonb) as r`;
    return (r as { rows: { title: string }[] }).rows.map((x) => x.title);
  };

  const at = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

  /** Анна видит всё: три ставит сама, одну ей ставит Яков. */
  async function seed(tx: Tx) {
    studio = null;
    const anna = await staff(tx, "Анна");
    const boris = await staff(tx, "Борис");
    const elena = await staff(tx, "Ёлка");
    const zoya = await staff(tx, "жанна");
    const yakov = await staff(tx, "Яков");
    await as(tx, anna);
    const c = await create(tx, { title: "Смета", assignees: [zoya], deadline: at(3) });
    await create(tx, { title: "аренда", assignees: [elena], deadline: at(1) });
    const done = await create(tx, { title: "Без срока", assignees: [boris] });
    await tx`select task_set_status(${c.tasks[0].id}, 'start')`;
    await as(tx, yakov);
    await create(tx, { title: "Ёлка в холле", assignees: [anna], deadline: at(2) });
    await as(tx, anna);
    return { done: done.tasks[0].id };
  }

  test("название, исполнитель, постановщик — без регистра, «ё» как «е», в обе стороны", async () => {
    await scenario(async (tx) => {
      await seed(tx);
      const title = ["аренда", "Без срока", "Ёлка в холле", "Смета"];
      expect(await list(tx, { sort: "title" })).toEqual(title);
      expect(await list(tx, { sort: "title", dir: "desc" })).toEqual([...title].reverse());
      // Анна, Борис, Ёлка, жанна.
      const assignee = ["Ёлка в холле", "Без срока", "аренда", "Смета"];
      expect(await list(tx, { sort: "assignee" })).toEqual(assignee);
      expect(await list(tx, { sort: "assignee", dir: "desc" })).toEqual([...assignee].reverse());
      // У равных — по сроку.
      expect(await list(tx, { sort: "creator" })).toEqual([
        "аренда",
        "Смета",
        "Без срока",
        "Ёлка в холле",
      ]);
      expect((await list(tx, { sort: "creator", dir: "desc" }))[0]).toBe("Ёлка в холле");
    });
  });

  test("срок: без срока — в конце в обе стороны; статус — в порядке фильтра", async () => {
    await scenario(async (tx) => {
      const { done } = await seed(tx);
      const asc = ["аренда", "Ёлка в холле", "Смета", "Без срока"];
      expect(await list(tx)).toEqual(asc);
      expect(await list(tx, { sort: "deadline", dir: "asc" })).toEqual(asc);
      expect(await list(tx, { sort: "deadline", dir: "desc" })).toEqual([
        "Смета",
        "Ёлка в холле",
        "аренда",
        "Без срока",
      ]);
      await tx`select task_set_status(${done}, 'complete')`;
      const status = await list(tx, { sort: "status", show_done: true });
      expect(status).toEqual(["аренда", "Ёлка в холле", "Смета", "Без срока"]);
      const back = await list(tx, { sort: "status", dir: "desc", show_done: true });
      expect(back.slice(0, 2)).toEqual(["Без срока", "Смета"]);
      // Завершённая при сортировке по сроку остаётся после открытых.
      expect((await list(tx, { sort: "deadline", dir: "desc", show_done: true })).at(-1)).toBe(
        "Без срока",
      );
    });
  });

  test("страницы со смещением идут в том же порядке", async () => {
    await scenario(async (tx) => {
      await seed(tx);
      const p = { sort: "assignee", dir: "desc" };
      const paged = [
        ...(await list(tx, { ...p, limit: 2, offset: 0 })),
        ...(await list(tx, { ...p, limit: 2, offset: 2 })),
      ];
      expect(paged).toEqual(await list(tx, p));
      // Неизвестный столбец — порядок по умолчанию, не ошибка.
      expect(await list(tx, { sort: "чужое" })).toEqual(await list(tx));
    });
  });
});
