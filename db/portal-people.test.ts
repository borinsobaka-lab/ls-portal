/**
 * Тесты списка людей портала portal_people_ids
 * (db/migrations/2026-12-16_z_portal_people_ids_speed.sql): человек в
 * нескольких клубах — один раз, клиент — нет, человек портала без клуба —
 * да; проверка is_portal_user — раз на человека, а не на каждую строку
 * user_roles (иначе создание пользователя упиралось в таймаут базы).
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

describe.skipIf(!url)("люди портала (база)", () => {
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

  async function user(tx: Tx): Promise<string> {
    await tx`set local session_replication_role = replica`;
    const [{ id }] =
      await tx`insert into auth.users (email) values (${`u-${crypto.randomUUID()}@example.com`}) returning id`;
    await tx`set local session_replication_role = origin`;
    return id as string;
  }

  test("каждый человек — один раз, проверка — раз на человека", async () => {
    await scenario(async (tx) => {
      const clubs: string[] = [];
      for (let i = 0; i < 5; i++) {
        const [{ id }] = await tx`insert into studios (name, format) values (${`Клуб ${i}`}, 'packages') returning id`;
        clubs.push(id as string);
      }
      const everywhere = await user(tx);
      for (const c of clubs) {
        await tx`insert into user_roles (user_id, studio_id, role) values (${everywhere}, ${c}, 'trainer'::app_role)`;
      }
      const client = await user(tx);
      await tx`insert into user_roles (user_id, studio_id, role) values (${client}, ${clubs[0]}, 'member'::app_role)`;
      const hq = await user(tx);
      await tx`insert into access_user_rights (user_id, portal) values (${hq}, true)`;

      const ids = (await tx`select id::text from public.portal_people_ids() id`).map(
        (r: { id: string }) => r.id,
      );
      expect(ids.filter((id: string) => id === everywhere)).toHaveLength(1);
      expect(ids).toContain(hq);
      expect(ids).not.toContain(client);

      // Сколько раз вызывалась is_portal_user: не больше, чем людей.
      await tx`set local track_functions = 'all'`;
      const before = await tx`select coalesce(sum(calls), 0)::int as n from pg_stat_xact_user_functions
                              where funcname = 'is_portal_user'`;
      const [{ people }] = await tx`select count(*)::int as people from public.portal_people_ids()`;
      const after = await tx`select coalesce(sum(calls), 0)::int as n from pg_stat_xact_user_functions
                             where funcname = 'is_portal_user'`;
      const [{ rows }] = await tx`select count(*)::int as rows from user_roles
                                  where role in ('owner', 'admin', 'trainer')`;
      const calls = after[0].n - before[0].n;
      expect(calls).toBeGreaterThan(0);
      expect(calls).toBeLessThanOrEqual(people + 1);
      expect(calls).toBeLessThan(rows);
    });
  });
});
