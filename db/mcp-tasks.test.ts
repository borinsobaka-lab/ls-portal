/**
 * Тесты правок «Задач» для ИИ-агентов (db/migrations/2026-12-26_c_mcp_tasks.sql):
 * чтение задачи агентом не отмечает её просмотренной, номера → id одним
 * запросом (только видимое), «Администратор задач», чек-лист с пунктами
 * одной транзакцией.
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

describe.skipIf(!url)("задачи для ИИ-агентов (база)", () => {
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

  /** Человек в портале: токен без подключения агента. */
  async function as(tx: Tx, userId: string) {
    await tx`reset role`;
    await tx`select set_config('request.jwt.claims', '', true)`;
    await tx`select set_config('request.jwt.claim.sub', ${userId}::text, true)`;
    await tx`set local role authenticated`;
  }
  /** ИИ-агент человека: в токене — id подключения (claim mcp_connection). */
  async function asAgent(tx: Tx, userId: string) {
    await tx`reset role`;
    await tx`select set_config('request.jwt.claim.sub', '', true)`;
    await tx`select set_config('request.jwt.claims', ${JSON.stringify({
      sub: userId,
      role: "authenticated",
      mcp_connection: crypto.randomUUID(),
    })}, true)`;
    await tx`set local role authenticated`;
  }
  async function asServer(tx: Tx) {
    await tx`reset role`;
    await tx`select set_config('request.jwt.claims', '', true)`;
    await tx`select set_config('request.jwt.claim.sub', '', true)`;
  }

  async function people(tx: Tx) {
    studio = null;
    const a = await staff(tx, "Анна Постановщик");
    const b = await staff(tx, "Борис Исполнитель");
    const d = await staff(tx, "Глеб Посторонний");
    return { a, b, d };
  }

  const create = async (tx: Tx, p: Record<string, unknown>) => {
    const [{ r }] = await tx`select task_create(${p}::jsonb) as r`;
    return (r as { tasks: { id: string; number: number }[] }).tasks[0];
  };
  const seenAt = async (tx: Tx, task: string, user: string) => {
    await asServer(tx);
    const rows = await tx`select seen_at from task_user_state where task_id = ${task} and user_id = ${user}`;
    return rows[0]?.seen_at ? new Date(rows[0].seen_at as string).getTime() : null;
  };
  const unseen = async (tx: Tx) => {
    const [{ c }] = await tx`select task_counters() as c`;
    return Number((c as { unseen: number }).unseen);
  };

  test("task_get: агент не отмечает задачу просмотренной, человек — отмечает", async () => {
    await scenario(async (tx) => {
      const { a, b } = await people(tx);
      await as(tx, a);
      const t = await create(tx, { title: "Сверить кассу", assignees: [b] });

      expect(await seenAt(tx, t.id, b)).toBeNull();
      await as(tx, b);
      expect(await unseen(tx)).toBe(1);

      // Агент исполнителя открыл задачу: карточка отдана, «новое» осталось.
      await asAgent(tx, b);
      const [{ r }] = await tx`select task_get(${t.number}) as r`;
      expect((r as { title: string; unseen: boolean }).title).toBe("Сверить кассу");
      expect((r as { unseen: boolean }).unseen).toBe(true);
      expect(await seenAt(tx, t.id, b)).toBeNull();
      await as(tx, b);
      expect(await unseen(tx)).toBe(1);

      // Сам исполнитель открыл — просмотрена.
      await tx`select task_get(${t.number})`;
      const first = await seenAt(tx, t.id, b);
      expect(first).not.toBeNull();
      await as(tx, b);
      expect(await unseen(tx)).toBe(0);

      // Новое событие, снова агент: отметка человека не сдвигается.
      await asServer(tx);
      await tx`update task_user_state set seen_at = now() - interval '1 hour'
                where task_id = ${t.id} and user_id = ${b}`;
      const before = await seenAt(tx, t.id, b);
      await asAgent(tx, b);
      await tx`select task_get(${t.number})`;
      expect(await seenAt(tx, t.id, b)).toBe(before);
      await as(tx, b);
      await tx`select task_get(${t.number})`;
      expect((await seenAt(tx, t.id, b))!).toBeGreaterThan(before!);

      // Права у агента те же: чужую задачу не видит.
      const { d } = { d: await staff(tx, "Дина Чужая") };
      await asAgent(tx, d);
      expect(await failure(tx, () => tx`select task_get(${t.number})`)).toContain("task_not_found");
    });
  });

  test("task_ids_by_numbers: только видимые задачи, до 200, ничего не отмечает", async () => {
    await scenario(async (tx) => {
      const { a, b, d } = await people(tx);
      await as(tx, a);
      const t1 = await create(tx, { title: "Первая", assignees: [b] });
      const t2 = await create(tx, { title: "Вторая" });
      await as(tx, d);
      const t3 = await create(tx, { title: "Чужая" });

      await as(tx, b);
      const mine = await tx`select * from task_ids_by_numbers(${[t1.number, t2.number, t3.number, 999999999]}::bigint[])`;
      expect(mine.map((r) => ({ number: Number(r.number), id: r.id, title: r.title }))).toEqual([
        { number: Number(t1.number), id: t1.id, title: "Первая" },
      ]);
      expect(await seenAt(tx, t1.id, b)).toBeNull();

      await as(tx, a);
      const own = await tx`select number from task_ids_by_numbers(${[t2.number, t1.number]}::bigint[])`;
      expect(own.map((r) => Number(r.number))).toEqual(
        [Number(t1.number), Number(t2.number)].sort((x, y) => x - y),
      );
      expect((await tx`select * from task_ids_by_numbers('{}'::bigint[])`).length).toBe(0);
      expect((await tx`select * from task_ids_by_numbers(null)`).length).toBe(0);

      const many = Array.from({ length: 201 }, (_, i) => i + 1);
      expect(
        await failure(tx, () => tx`select * from task_ids_by_numbers(${many}::bigint[])`),
      ).toContain("too_many");

      // Без входа и не человеку портала — отказ.
      await tx`reset role`;
      await tx`select set_config('request.jwt.claim.sub', '', true)`;
      await tx`set local role anon`;
      expect(
        await failure(tx, () => tx`select * from task_ids_by_numbers(${[t1.number]}::bigint[])`),
      ).not.toBeNull();
    });
  });

  test("task_is_admin: право «Администратор задач»", async () => {
    await scenario(async (tx) => {
      const { a } = await people(tx);
      await as(tx, a);
      const [{ r }] = await tx`select task_is_admin() as r`;
      const [{ expected }] =
        await tx`select coalesce(access_has_right(${a}::uuid, 'tasks.admin'), false) as expected`;
      expect(r).toBe(expected);
      expect(typeof r).toBe("boolean");
    });
  });

  test("task_checklist_create: чек-лист с пунктами целиком или никак", async () => {
    await scenario(async (tx) => {
      const { a, b, d } = await people(tx);
      await as(tx, a);
      const t = await create(tx, { title: "Открытие клуба", assignees: [b] });

      const [{ id }] = await tx`select task_checklist_create(${t.id}::uuid, 'Шаги',
        ${[{ text: "Ключи" }, { text: "Касса", assignee_id: b }, { text: "Свет", assignee_id: null }]}::jsonb) as id`;
      await asServer(tx);
      const items = await tx`select text, assignee_id from task_checklist_items
                              where checklist_id = ${id} order by sort_order`;
      expect(items.map((i) => i.text)).toEqual(["Ключи", "Касса", "Свет"]);
      expect(items[1].assignee_id).toBe(b);

      // Сбой на втором пункте (пустой текст): нет ни чек-листа, ни первого пункта.
      await as(tx, a);
      const err = await failure(
        tx,
        () => tx`select task_checklist_create(${t.id}::uuid, 'Сломанный',
          ${[{ text: "Раз" }, { text: "  " }]}::jsonb)`,
      );
      expect(err).toContain("task_item_invalid");
      await asServer(tx);
      const lists = await tx`select title from task_checklists where task_id = ${t.id}`;
      expect(lists.map((l) => l.title)).toEqual(["Шаги"]);

      // Без пунктов — просто чек-лист.
      await as(tx, a);
      await tx`select task_checklist_create(${t.id}::uuid, 'Пустой', '[]'::jsonb)`;
      await asServer(tx);
      expect(
        Number((await tx`select count(*) as n from task_checklists where task_id = ${t.id}`)[0].n),
      ).toBe(2);

      // Права — как у кнопки: посторонний не может, наблюдатель тоже.
      await as(tx, d);
      expect(
        await failure(tx, () => tx`select task_checklist_create(${t.id}::uuid, 'Чужой', '[]'::jsonb)`),
      ).toContain("task_not_found");

      const big = Array.from({ length: 101 }, (_, i) => ({ text: `п${i}` }));
      await as(tx, a);
      expect(
        await failure(
          tx,
          () => tx`select task_checklist_create(${t.id}::uuid, 'Много', ${big}::jsonb)`,
        ),
      ).toContain("task_too_many_items");
    });
  });
});
