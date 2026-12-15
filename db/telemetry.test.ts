/**
 * Тесты «Скорости и ошибок» (db/migrations/2026-12-15_z_portal_telemetry.sql):
 * замеры принимает только от человека портала, режет длины и параметры
 * адресов, держит пределы (50 за вызов, 300 в час), таблица закрыта
 * браузеру, отчёт — только суперадминистратору (portal.admin), чистка —
 * только серверу.
 *
 * Нужна база с полной схемой — как для db/bug-reports.test.ts:
 *   bash db/test/build-schema.sh postgres://postgres@localhost:5432/base40_test
 *   TEST_SCHEMA_DATABASE_URL=postgres://postgres@localhost:5432/base40_test bun test db
 * Без переменной тесты пропускаются. Каждый сценарий откатывается.
 */
import { SQL } from "bun";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

const url = process.env.TEST_SCHEMA_DATABASE_URL;

type Tx = SQL;

class Rollback extends Error {}

type Event = Record<string, unknown>;
type PageRow = {
  route: string;
  device: string;
  metric: string;
  n: number;
  p50: number;
  p75: number;
  p95: number;
};
type RequestRow = {
  name: string;
  n: number;
  samples: number;
  p50: number;
  p95: number;
  max: number;
  slow: number;
};
type ErrorRow = {
  message: string;
  n: number;
  users: number;
  versions: string[];
  routes: string[];
  devices: string[];
  stack: string | null;
};
type Overview = {
  days: number;
  events: number;
  pages: PageRow[];
  requests: RequestRow[];
  errors: ErrorRow[];
};

const ROUTE = "/_authenticated/tasks/$number";
const base = { route: ROUTE, version: "1.50", device: "desktop" };

describe.skipIf(!url)("скорость и ошибки портала (база)", () => {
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

  async function user(tx: Tx): Promise<string> {
    await tx`set local session_replication_role = replica`;
    const [{ id }] =
      await tx`insert into auth.users (email) values (${`u-${crypto.randomUUID()}@example.com`}) returning id`;
    await tx`set local session_replication_role = origin`;
    return id as string;
  }

  async function staff(tx: Tx, name = "Сотрудник"): Promise<string> {
    const [{ id: studioId }] =
      await tx`insert into studios (name, format) values ('Тест', 'packages') returning id`;
    const id = await user(tx);
    await tx`insert into user_roles (user_id, studio_id, role) values (${id}, ${studioId}, 'admin'::app_role)`;
    await tx`insert into profiles (id, studio_id, full_name, email) values (${id}, ${studioId}, ${name}, 'staff@example.com')
             on conflict (id) do update set full_name = excluded.full_name, email = excluded.email`;
    return id;
  }

  async function superadmin(tx: Tx): Promise<string> {
    const id = await user(tx);
    await tx`set local session_replication_role = replica`;
    await tx`insert into access_user_rights (user_id, portal, rights) values (${id}, true, '{portal.admin}')`;
    await tx`set local session_replication_role = origin`;
    return id;
  }

  async function as(tx: Tx, userId: string) {
    await tx`select set_config('request.jwt.claim.sub', ${userId}::text, true)`;
    await tx`set local role authenticated`;
  }
  async function asServer(tx: Tx) {
    await tx`reset role`;
    await tx`select set_config('request.jwt.claim.sub', '', true)`;
  }

  const submit = async (tx: Tx, events: unknown): Promise<number> => {
    const [{ n }] = await tx`select portal_telemetry_submit(${JSON.stringify(events)}::text::jsonb) as n`;
    return n as number;
  };
  const overview = async (tx: Tx, days = 7): Promise<Overview> => {
    const [{ o }] = await tx`select portal_telemetry_overview(${days}) as o`;
    return o as Overview;
  };

  test("приём: виды событий, обрезка длин и параметров адресов", async () => {
    await scenario(async (tx) => {
      const s = await staff(tx);
      await as(tx, s);
      const events: Event[] = [
        { ...base, kind: "vital", name: "LCP", value: 1234.5 },
        { ...base, kind: "nav", name: "nav", value: 180, device: "phone" },
        { ...base, kind: "rpc", name: "rpc/task_list", value: 950, weight: 20 },
        {
          kind: "error",
          name: `Не удалось   загрузить\nhttps://portal.example/tasks/15?token=secret#x ${"я".repeat(400)}`,
          route: `${ROUTE}?id=15#frag`,
          version: "1.50-очень-длинная-версия-портала",
          device: "планшет",
          stack: `Error: x\n at f (https://portal.example/assets/a.js?v=1:10:5)\n${"s".repeat(5000)}`,
        },
        // Непонятное — пропускается без ошибки.
        { ...base, kind: "vital", name: "FOO", value: 1 },
        { ...base, kind: "rpc", name: "rpc/task_list?select=*", value: 5 },
        { ...base, kind: "rpc", name: "rpc/x", value: "быстро" },
        { ...base, kind: "spy", name: "x", value: 1 },
        { ...base, kind: "nav", name: "nav" },
        "строка",
        null,
      ];
      expect(await submit(tx, events)).toBe(4);
      expect(await submit(tx, { kind: "error", name: "не массив" })).toBe(0);
      expect(await submit(tx, null)).toBe(0);

      await asServer(tx);
      const rows = await tx`select * from portal_telemetry where user_id = ${s} order by id`;
      expect(rows.map((r: { kind: string }) => r.kind)).toEqual(["vital", "nav", "rpc", "error"]);
      expect(rows[0].value).toBeCloseTo(1234.5, 1);
      expect(rows[0].route).toBe(ROUTE);
      expect(rows[0].detail).toBeNull();
      expect(rows[1].device).toBe("phone");
      expect(rows[2].weight).toBe(20);
      const err = rows[3];
      expect(err.name.length).toBe(200);
      expect(err.name).toStartWith("Не удалось загрузить https://portal.example/tasks/15 я");
      expect(err.name).not.toContain("secret");
      expect(err.route).toBe(ROUTE);
      expect(err.version.length).toBe(20);
      expect(err.device).toBe("desktop");
      expect(err.weight).toBe(1);
      expect(err.detail.stack.length).toBe(1500);
      expect(err.detail.stack).toContain("assets/a.js:10:5");
      expect(err.detail.stack).not.toContain("?v=1");
    });
  });

  test("числа: вне границ — к границам, вес только у запросов", async () => {
    await scenario(async (tx) => {
      const s = await staff(tx);
      await as(tx, s);
      await submit(tx, [
        { ...base, kind: "rpc", name: "profiles", value: 1e12, weight: 1e9 },
        { ...base, kind: "rpc", name: "profiles", value: -5, weight: -3 },
        { ...base, kind: "vital", name: "CLS", value: 0.12, weight: 500 },
      ]);
      await asServer(tx);
      const rows =
        await tx`select value, weight from portal_telemetry where user_id = ${s} order by id`;
      expect(rows[0].value).toBe(600000);
      expect(rows[0].weight).toBe(1000);
      expect(rows[1].value).toBe(0);
      expect(rows[1].weight).toBe(1);
      expect(rows[2].value).toBeCloseTo(0.12, 3);
      expect(rows[2].weight).toBe(1);
    });
  });

  test("посторонний и не вошедший — отказ", async () => {
    await scenario(async (tx) => {
      const stranger = await user(tx);
      await as(tx, stranger);
      const event = [{ ...base, kind: "nav", name: "nav", value: 100 }];
      expect(await failure(tx, () => submit(tx, event))).toContain("forbidden");
      await asServer(tx);
      await tx`set local role authenticated`;
      expect(await failure(tx, () => submit(tx, event))).toContain("forbidden");
      await tx`reset role`;
      await tx`set local role anon`;
      expect(await failure(tx, () => submit(tx, event))).toContain("permission");
    });
  });

  test("пределы: 50 событий за вызов, 300 в час — лишнее молча отбрасывается", async () => {
    await scenario(async (tx) => {
      const s = await staff(tx);
      const other = await staff(tx);
      await as(tx, s);
      const batch = (n: number) =>
        Array.from({ length: n }, (_, i) => ({ ...base, kind: "nav", name: "nav", value: i }));
      expect(await submit(tx, batch(80))).toBe(50);
      for (let i = 0; i < 4; i++) expect(await submit(tx, batch(50))).toBe(50);
      // Осталось 50 из 300: пачка по 30, потом 20 из 30, потом ничего.
      expect(await submit(tx, batch(30))).toBe(30);
      expect(await submit(tx, batch(30))).toBe(20);
      expect(await submit(tx, batch(30))).toBe(0);

      // У другого человека свой счёт.
      await asServer(tx);
      await as(tx, other);
      expect(await submit(tx, batch(5))).toBe(5);

      await asServer(tx);
      const [{ n }] =
        await tx`select count(*)::int as n from portal_telemetry where user_id = ${s}`;
      expect(n).toBe(300);
      // Новый час — счёт заново.
      await tx`update portal_telemetry_quota set hour_start = hour_start - interval '1 hour' where user_id = ${s}`;
      await as(tx, s);
      expect(await submit(tx, batch(10))).toBe(10);
    });
  });

  test("таблицы закрыты браузеру, отчёт — только суперадминистратору", async () => {
    await scenario(async (tx) => {
      const s = await staff(tx);
      const admin = await superadmin(tx);
      await as(tx, s);
      await submit(tx, [{ ...base, kind: "nav", name: "nav", value: 100 }]);
      expect(await failure(tx, () => tx`select * from portal_telemetry`)).toContain("permission");
      expect(await failure(tx, () => tx`select * from portal_telemetry_quota`)).toContain(
        "permission",
      );
      expect(
        await failure(
          tx,
          () => tx`insert into portal_telemetry (kind, name) values ('nav', 'nav')`,
        ),
      ).toContain("permission");
      expect(await failure(tx, () => overview(tx))).toContain("forbidden");
      expect(await failure(tx, () => tx`select portal_telemetry_housekeeping()`)).toContain(
        "permission",
      );
      await asServer(tx);
      await as(tx, admin);
      expect(await failure(tx, () => tx`select portal_telemetry_housekeeping()`)).toContain(
        "permission",
      );
      const o = await overview(tx);
      expect(o.days).toBe(7);
      expect(o.pages.some((p) => p.route === ROUTE && p.metric === "nav")).toBe(true);
    });
  });

  test("отчёт: страницы по устройствам, запросы с весами, ошибки по тексту", async () => {
    await scenario(async (tx) => {
      const a = await staff(tx);
      const b = await staff(tx);
      const admin = await superadmin(tx);
      // Чужие строки базы не мешают: своя страница и свои имена.
      const route = `/_authenticated/t-${crypto.randomUUID().slice(0, 8)}`;
      const rpc = `rpc/t_${crypto.randomUUID().slice(0, 8)}`;
      const message = `TypeError ${crypto.randomUUID()}`;
      const ctx = { route, version: "1.50", device: "desktop" };

      await as(tx, a);
      await submit(tx, [
        ...[1000, 2000, 3000, 4000, 5000].map((value) => ({
          ...ctx,
          kind: "vital",
          name: "LCP",
          value,
        })),
        { ...ctx, kind: "vital", name: "LCP", value: 9000, device: "phone" },
        { ...ctx, kind: "nav", name: "nav", value: 150 },
        // 4 выборочных быстрых (каждый — за 20 запросов) и 20 медленных.
        ...[100, 200, 300, 400].map((value) => ({
          ...ctx,
          kind: "rpc",
          name: rpc,
          value,
          weight: 20,
        })),
        ...Array.from({ length: 20 }, (_, i) => ({
          ...ctx,
          kind: "rpc",
          name: rpc,
          value: 1000 + i,
          weight: 1,
        })),
        { ...ctx, kind: "error", name: message, stack: "старый стек" },
      ]);
      await asServer(tx);
      await tx`update portal_telemetry set created_at = now() - interval '1 hour' where name = ${message}`;
      await as(tx, b);
      await submit(tx, [
        {
          ...ctx,
          kind: "error",
          name: message,
          stack: "свежий стек",
          version: "1.51",
          device: "phone",
        },
        { ...ctx, kind: "error", name: message, route: "/_authenticated/kb/$baseId" },
      ]);
      // Старше периода — в отчёт за день не входит.
      await submit(tx, [{ ...ctx, kind: "vital", name: "TTFB", value: 77 }]);
      await asServer(tx);
      await tx`update portal_telemetry set created_at = now() - interval '3 days' where route = ${route} and name = 'TTFB'`;

      await as(tx, admin);
      const o = await overview(tx, 1);
      const page = (device: string, metric: string) =>
        o.pages.find((p) => p.route === route && p.device === device && p.metric === metric);
      expect(page("desktop", "LCP")).toMatchObject({ n: 5, p50: 3000, p75: 4000, p95: 4800 });
      expect(page("phone", "LCP")).toMatchObject({ n: 1, p50: 9000 });
      expect(page("desktop", "nav")).toMatchObject({ n: 1, p50: 150 });
      expect(page("desktop", "TTFB")).toBeUndefined();
      expect(
        (await overview(tx, 7)).pages.some((p) => p.route === route && p.metric === "TTFB"),
      ).toBe(true);

      // 4 × 20 + 20 = 100 запросов; медиана — среди быстрых, 20 % медленных.
      const req = o.requests.find((r) => r.name === rpc);
      expect(req).toMatchObject({ n: 100, samples: 24, p50: 300, slow: 20, max: 1019 });
      expect(req!.p95).toBeGreaterThanOrEqual(1000);

      const err = o.errors.find((e) => e.message === message);
      expect(err).toMatchObject({ n: 3, users: 2, stack: "свежий стек" });
      expect(err!.versions.sort()).toEqual(["1.50", "1.51"]);
      expect(err!.routes.sort()).toEqual(["/_authenticated/kb/$baseId", route].sort());
      expect(err!.devices.sort()).toEqual(["desktop", "phone"]);
    });
  });

  test("чистка: старше 30 дней — только сервером", async () => {
    await scenario(async (tx) => {
      const s = await staff(tx);
      await as(tx, s);
      await submit(tx, [
        { ...base, kind: "nav", name: "nav", value: 1 },
        { ...base, kind: "nav", name: "nav", value: 2 },
      ]);
      await asServer(tx);
      await tx`update portal_telemetry set created_at = now() - interval '31 days'
                where user_id = ${s} and value = 1`;
      await tx`update portal_telemetry_quota set hour_start = now() - interval '2 days' where user_id = ${s}`;
      await tx`set local role service_role`;
      const [{ n }] = await tx`select portal_telemetry_housekeeping() as n`;
      expect(n).toBeGreaterThanOrEqual(1);
      await tx`reset role`;
      const left = await tx`select value from portal_telemetry where user_id = ${s}`;
      expect(left.map((r: { value: number }) => r.value)).toEqual([2]);
      const quota = await tx`select 1 from portal_telemetry_quota where user_id = ${s}`;
      expect(quota.length).toBe(0);
    });
  });
});
