/**
 * Тесты просьб фоновому контейнеру
 * (db/migrations/2026-12-15_portal_worker_kicks.sql): одна строка на ключ,
 * забранное не выдаётся второй раз, браузеру закрыто.
 *
 * Нужна база с полной схемой — как для db/knowledge-base.test.ts:
 *   bash db/test/build-schema.sh postgres://postgres@localhost:5432/base40_test
 *   TEST_SCHEMA_DATABASE_URL=postgres://postgres@localhost:5432/base40_test bun test db
 * Без переменной тесты пропускаются. Каждый сценарий откатывается.
 */
import { SQL } from "bun";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

const url = process.env.TEST_SCHEMA_DATABASE_URL;

class Rollback extends Error {}

describe.skipIf(!url)("просьбы фоновому контейнеру (база)", () => {
  let db: SQL;

  beforeAll(() => {
    db = new SQL(url!);
  });
  afterAll(async () => {
    await db.close();
  });

  async function scenario(fn: (tx: SQL) => Promise<void>) {
    try {
      await db.begin(async (tx) => {
        await fn(tx as unknown as SQL);
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    }
  }

  test("повтор не задваивает, забранное не выдаётся снова, старое не выполняется", async () => {
    await scenario(async (tx) => {
      await tx`select portal_worker_kick('push')`;
      await tx`select portal_worker_kick(' push ')`;
      await tx`select portal_worker_kick('an:quiz_sheets')`;
      await tx`select portal_worker_kick('')`;
      const taken = await tx`select portal_worker_kicks_take() as key`;
      expect(taken.map((r: { key: string }) => r.key).sort()).toEqual(["an:quiz_sheets", "push"]);
      expect(await tx`select portal_worker_kicks_take() as key`).toHaveLength(0);

      await tx`insert into portal_worker_kicks (key, requested_at) values ('onec', now() - interval '2 days')`;
      expect(await tx`select portal_worker_kicks_take() as key`).toHaveLength(0);
      expect(await tx`select 1 from portal_worker_kicks`).toHaveLength(0);
    });
  });

  test("браузеру закрыто", async () => {
    await scenario(async (tx) => {
      await tx`set local role authenticated`;
      let message = "";
      try {
        await tx`select portal_worker_kick('push')`;
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message).toContain("permission denied");
    });
  });
});
