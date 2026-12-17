/**
 * Тесты интеграции календаря с Google (db/migrations/2026-12-16_zz_calendar_google.sql):
 * настройки только своего подключения, что выгружается (личный календарь,
 * приглашения без отклонённых, выбранные общие), отметка «есть что
 * выгрузить» триггерами, загруженные события Google — только владельцу и
 * только выбранных календарей, права на функции.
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

type ExportRows = {
  export_enabled: boolean;
  tz: string;
  events: { id: string; title: string; reminders: number[]; off_weekdays: string[] | null }[];
  links: { event_id: string }[];
};

describe.skipIf(!url)("календарь: Google (база)", () => {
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

  async function staff(tx: Tx, studio: string, name: string): Promise<string> {
    await tx`set local session_replication_role = replica`;
    const [{ id }] =
      await tx`insert into auth.users (email) values (${`u-${crypto.randomUUID()}@example.com`}) returning id`;
    await tx`set local session_replication_role = origin`;
    await tx`insert into user_roles (user_id, studio_id, role) values (${id}, ${studio}, 'admin'::app_role)`;
    await tx`insert into profiles (id, studio_id, full_name, email) values (${id}, ${studio}, ${name}, 'x@example.com')
             on conflict (id) do update set full_name = excluded.full_name`;
    await tx`insert into portal_users (user_id) values (${id}) on conflict do nothing`;
    await tx`insert into portal_user_settings (user_id, timezone) values (${id}, 'Europe/Moscow')
             on conflict (user_id) do update set timezone = excluded.timezone`;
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
    const [{ id: studio }] =
      await tx`insert into studios (name, format) values ('Тест', 'packages') returning id`;
    const a = await staff(tx, studio, "Анна Организатор");
    const b = await staff(tx, studio, "Борис Участник");
    const c = await staff(tx, studio, "Вера Коллега");
    return { a, b, c };
  }

  async function connect(tx: Tx, user: string) {
    await asServer(tx);
    const calendars = [
      { id: "anna@gmail.com", name: "Анна", color: "#039be5", primary: true },
      { id: "work@group", name: "Работа", color: "#7986cb" },
      { id: "lfp@group", name: "LadyFitPro", color: "#e67c73", own: true },
    ];
    await tx`insert into cal_google_accounts (user_id, google_email, token_cipher, google_calendars,
                                              import_calendar_ids, own_calendar_id, export_dirty_at)
             values (${user}, 'anna@gmail.com', 'x', ${calendars}::jsonb, '{anna@gmail.com}', 'lfp@group', null)`;
  }

  const save = async (tx: Tx, id: string | null, p: Record<string, unknown>) => {
    const [{ r }] = await tx`select cal_event_save(${id}, ${p}::jsonb) as r`;
    return r as string;
  };
  const rows = async (tx: Tx, user: string) => {
    await asServer(tx);
    const [{ r }] = await tx`select cal_google_export_rows(${user}) as r`;
    return r as ExportRows;
  };
  const dirty = async (tx: Tx, user: string) => {
    await asServer(tx);
    const [{ d }] =
      await tx`select export_dirty_at is not null as d from cal_google_accounts where user_id = ${user}`;
    return d as boolean;
  };

  test("что выгружается и отметка «есть изменения»", async () => {
    await scenario(async (tx) => {
      const { a, b, c } = await people(tx);
      await connect(tx, b);
      expect(await dirty(tx, b)).toBe(false);

      // Анна приглашает Бориса — у Бориса есть что выгрузить.
      await as(tx, a);
      const meet = await save(tx, null, {
        title: "Планёрка",
        starts_at: "2099-11-10T07:00:00Z",
        ends_at: "2099-11-10T08:00:00Z",
        attendees: [b],
        reminders: [10, 60],
      });
      expect(await dirty(tx, b)).toBe(true);

      // Своё событие Бориса и приглашение; напоминания — его.
      await as(tx, b);
      const own = await save(tx, null, {
        title: "Зал",
        starts_at: "2099-11-11T15:00:00Z",
        ends_at: "2099-11-11T16:00:00Z",
      });
      await tx`select cal_event_my_reminders(${meet}, ${[5]}::jsonb)`;
      let r = await rows(tx, b);
      expect(r.export_enabled).toBe(true);
      expect(r.tz).toBe("Europe/Moscow");
      expect(r.events.map((e) => e.title).sort()).toEqual(["Зал", "Планёрка"]);
      expect(r.events.find((e) => e.id === meet)?.reminders).toEqual([5]);

      // Отклонил — не выгружается; без приглашений — только своё.
      await as(tx, b);
      await tx`select cal_event_respond(${meet}, 'declined')`;
      r = await rows(tx, b);
      expect(r.events.map((e) => e.id)).toEqual([own]);

      // Общий календарь — только выбранный и видимый.
      await as(tx, c);
      const [{ id: shared }] = await tx`select cal_calendar_save(null, ${{
        name: "Акции",
        access: [{ subject: "user", user_id: b, level: "view" }],
      }}::jsonb) as id`;
      await save(tx, null, {
        calendar_id: shared,
        title: "Чёрная пятница",
        all_day: true,
        starts_at: "2099-11-27T10:00:00Z",
      });
      expect((await rows(tx, b)).events).toHaveLength(1);
      await as(tx, b);
      await tx`select cal_google_settings_save(${{ export_shared: [shared], export_personal: false }}::jsonb)`;
      r = await rows(tx, b);
      expect(r.events.map((e) => e.title)).toEqual(["Чёрная пятница"]);

      // Событие общего календаря поменяли — у Бориса снова есть что выгрузить.
      await asServer(tx);
      await tx`update cal_google_accounts set export_dirty_at = null where user_id = ${b}`;
      await tx`update cal_events set title = 'Распродажа' where calendar_id = ${shared}`;
      expect(await dirty(tx, b)).toBe(true);

      // Выгрузка выключена — событий нет.
      await as(tx, b);
      await tx`select cal_google_settings_save(${{ export_enabled: false }}::jsonb)`;
      r = await rows(tx, b);
      expect(r.export_enabled).toBe(false);
      expect(r.events).toEqual([]);
    });
  });

  test("«по рабочим дням» — будние выходные из производственного календаря", async () => {
    await scenario(async (tx) => {
      const { b } = await people(tx);
      await connect(tx, b);
      await as(tx, b);
      const start = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
      await save(tx, null, {
        title: "Летучка",
        starts_at: `${start}T06:00:00Z`,
        ends_at: `${start}T06:15:00Z`,
        rrule: { freq: "workdays" },
      });
      const r = await rows(tx, b);
      const off = r.events[0].off_weekdays ?? [];
      // Без производственного календаря будние дни рабочие.
      expect(Array.isArray(off)).toBe(true);
      for (const d of off) expect([1, 2, 3, 4, 5]).toContain(new Date(d).getUTCDay());
    });
  });

  test("настройки и загруженные события — только свои", async () => {
    await scenario(async (tx) => {
      const { a, b } = await people(tx);
      await connect(tx, b);

      // Не подключён — настройки не сохранить.
      await as(tx, a);
      expect(await failure(tx, () => tx`select cal_google_settings_save('{}'::jsonb)`)).toContain(
        "cal_google_not_connected",
      );
      const [{ g: none }] = await tx`select cal_google_get() as g`;
      expect(none).toBeNull();

      // Сервер кладёт события двух календарей.
      await asServer(tx);
      await tx`select cal_google_import_store(${b}, 'anna@gmail.com', ${[
        {
          id: "e1",
          title: "Стоматолог",
          start: "2099-11-10T07:00:00Z",
          end: "2099-11-10T08:00:00Z",
        },
        { id: "e2", title: "Отпуск", all_day: true, day_from: "2099-11-12", day_to: "2099-11-13" },
        { id: "e2", title: "Дубль" },
      ]}::jsonb)`;
      await tx`select cal_google_import_store(${b}, 'work@group', ${[
        { id: "w1", title: "Созвон", start: "2099-11-10T09:00:00Z", end: "2099-11-10T10:00:00Z" },
      ]}::jsonb)`;

      await as(tx, b);
      const range = async () => {
        const [{ r }] =
          await tx`select cal_google_range('2099-11-09T00:00:00Z', '2099-11-20T00:00:00Z') as r`;
        return r as { id: string; title: string; start: string; all_day: boolean }[];
      };
      let list = await range();
      // Календарь «Работа» не выбран — его событий нет.
      expect(list.map((x) => x.id)).toEqual(["e1", "e2"]);
      // Весь день — с полуночи по поясу человека (Москва, UTC+3).
      expect(new Date(list[1].start).toISOString()).toBe("2099-11-11T21:00:00.000Z");

      // Свой календарь «LadyFitPro» и чужие id в загрузку не берутся.
      await tx`select cal_google_settings_save(${{
        import_calendar_ids: ["work@group", "lfp@group", "чужой"],
      }}::jsonb)`;
      const [{ g }] = await tx`select cal_google_get() as g`;
      expect((g as { import_calendar_ids: string[] }).import_calendar_ids).toEqual(["work@group"]);
      // Снятый календарь уходит сразу.
      list = await range();
      expect(list.map((x) => x.id)).toEqual(["w1"]);

      // Другой человек чужого не видит.
      await as(tx, a);
      const [{ r: other }] =
        await tx`select cal_google_range('2099-11-09T00:00:00Z', '2099-11-20T00:00:00Z') as r`;
      expect(other).toEqual([]);

      // Загрузку выключили — пусто.
      await as(tx, b);
      await tx`select cal_google_settings_save(${{ import_enabled: false }}::jsonb)`;
      expect(await range()).toEqual([]);
    });
  });

  test("права: таблицы и серверные функции закрыты браузеру", async () => {
    await scenario(async (tx) => {
      const { b } = await people(tx);
      await connect(tx, b);
      await as(tx, b);
      expect(await failure(tx, () => tx`select * from cal_google_accounts`)).toContain(
        "permission denied",
      );
      expect(await failure(tx, () => tx`select cal_google_export_rows(${b})`)).toContain(
        "permission denied",
      );
      expect(await failure(tx, () => tx`select cal_google_due(10)`)).toContain("permission denied");
      expect(
        await failure(tx, () => tx`select cal_google_import_store(${b}, 'x', '[]'::jsonb)`),
      ).toContain("permission denied");

      // Сервер видит, кому пора, и «Синхронизировать сейчас» ставит в очередь.
      await asServer(tx);
      await tx`update cal_google_accounts set import_due_at = now() + interval '1 hour',
                                               export_checked_at = now() where user_id = ${b}`;
      let [{ d }] = await tx`select cal_google_due(10) as d`;
      expect((d as { user_id: string }[]).some((x) => x.user_id === b)).toBe(false);
      await as(tx, b);
      await tx`select cal_google_sync_request()`;
      await asServer(tx);
      [{ d }] = await tx`select cal_google_due(10) as d`;
      expect(
        (d as { user_id: string; import: boolean; export: boolean }[]).find((x) => x.user_id === b),
      ).toMatchObject({ import: true, export: true });
    });
  });

  test("аренда: подключение берёт в работу один контейнер", async () => {
    await scenario(async (tx) => {
      const { b } = await people(tx);
      await connect(tx, b);
      await as(tx, b);
      expect(await failure(tx, () => tx`select cal_google_claim(10)`)).toContain(
        "permission denied",
      );
      await asServer(tx);
      await tx`update cal_google_accounts set import_due_at = now() - interval '1 minute' where user_id = ${b}`;
      type Due = { user_id: string; import: boolean }[];
      let [{ d }] = await tx`select cal_google_claim(10) as d`;
      expect((d as Due).find((x) => x.user_id === b)).toMatchObject({ import: true });
      // Пока аренда не снята, второй раз не отдаётся.
      [{ d }] = await tx`select cal_google_claim(10) as d`;
      expect((d as Due).some((x) => x.user_id === b)).toBe(false);
      // Сняли (или истекла) — снова отдаётся, если пора.
      await tx`update cal_google_accounts set sync_lease_until = null where user_id = ${b}`;
      [{ d }] = await tx`select cal_google_claim(10) as d`;
      expect((d as Due).some((x) => x.user_id === b)).toBe(true);
    });
  });
});
