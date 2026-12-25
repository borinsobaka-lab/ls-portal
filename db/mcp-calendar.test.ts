/**
 * Тесты «Календаря» для ИИ-агентов (db/migrations/2026-12-26_f_mcp_calendar.sql):
 * сколько у серии изменённых и отменённых повторений — их сбросит смена
 * времени серии.
 *
 *   bash db/test/build-schema.sh postgres://postgres@localhost:5432/mcp_cal
 *   TEST_SCHEMA_DATABASE_URL=postgres://postgres@localhost:5432/mcp_cal bun test db/mcp-calendar.test.ts
 * Без переменной тесты пропускаются. Каждый сценарий откатывается.
 */
import { SQL } from "bun";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

const url = process.env.TEST_SCHEMA_DATABASE_URL;

type Tx = SQL;
class Rollback extends Error {}

describe.skipIf(!url)("календарь для ИИ-агентов (база)", () => {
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

  async function people(tx: Tx) {
    studio = null;
    const a = await staff(tx, "Анна Организатор");
    const b = await staff(tx, "Борис Участник");
    const c = await staff(tx, "Вера Коллега");
    const d = await staff(tx, "Глеб Посторонний");
    await asServer(tx);
    for (const u of [a, b, c, d]) {
      await tx`insert into portal_users (user_id) values (${u}) on conflict do nothing`;
      await tx`insert into portal_user_settings (user_id, timezone) values (${u}, 'Europe/Moscow')
               on conflict (user_id) do update set timezone = excluded.timezone`;
    }
    return { a, b, c, d };
  }

  const save = async (tx: Tx, id: string | null, p: Record<string, unknown>) => {
    const [{ r }] = await tx`select cal_event_save(${id}, ${p}::jsonb) as r`;
    return r as string;
  };
  const changes = async (tx: Tx, id: string) => {
    const [{ r }] = await tx`select cal_event_series_changes(${id}) as r`;
    return r as { changed: number; cancelled: number };
  };

  test("изменённые и отменённые повторения серии", async () => {
    await scenario(async (tx) => {
      const { a, b, d } = await people(tx);
      await as(tx, a);
      const single = await save(tx, null, {
        title: "Разовая",
        starts_at: "2099-11-02T07:00:00Z",
        ends_at: "2099-11-02T08:00:00Z",
      });
      expect(await changes(tx, single)).toEqual({ changed: 0, cancelled: 0 });

      const ev = await save(tx, null, {
        title: "Планёрка",
        starts_at: "2099-11-02T07:00:00Z",
        ends_at: "2099-11-02T08:00:00Z",
        rrule: { freq: "daily" },
        attendees: [b],
      });
      expect(await changes(tx, ev)).toEqual({ changed: 0, cancelled: 0 });

      // Одно повторение изменили, два отменили.
      await tx`select cal_event_occurrence_save(${ev}, '2099-11-04T07:00:00Z', '{"title":"Планёрка (перенос)"}'::jsonb)`;
      await tx`select cal_event_delete(${ev}, '2099-11-05T07:00:00Z')`;
      await tx`select cal_event_delete(${ev}, '2099-11-06T07:00:00Z')`;
      expect(await changes(tx, ev)).toEqual({ changed: 1, cancelled: 2 });

      // Участник видит событие — видит и числа; посторонний — нет.
      await as(tx, b);
      expect(await changes(tx, ev)).toEqual({ changed: 1, cancelled: 2 });
      await as(tx, d);
      expect(await failure(tx, () => changes(tx, ev))).not.toBeNull();

      // Агент (claim mcp_connection в JWT) получает то же, что человек.
      await tx`reset role`;
      await tx`select set_config('request.jwt.claims', ${JSON.stringify({
        sub: a,
        role: "authenticated",
        mcp_connection: crypto.randomUUID(),
      })}, true)`;
      await tx`select set_config('request.jwt.claim.sub', ${a}::text, true)`;
      await tx`set local role authenticated`;
      expect(await changes(tx, ev)).toEqual({ changed: 1, cancelled: 2 });

      // Смена времени серии сбрасывает и те, и другие.
      await save(tx, ev, { starts_at: "2099-11-02T09:00:00Z", ends_at: "2099-11-02T10:00:00Z" });
      expect(await changes(tx, ev)).toEqual({ changed: 0, cancelled: 0 });
    });
  });

  test("анониму функция не выдана", async () => {
    await scenario(async (tx) => {
      await tx`set local role anon`;
      expect(
        await failure(tx, () => tx`select cal_event_series_changes(${crypto.randomUUID()})`),
      ).toContain("permission denied");
    });
  });
});
