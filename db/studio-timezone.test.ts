/**
 * Часовой пояс клуба (db/migrations/2026-12-17_zzzzz_club_41_studio_timezone.sql):
 * по умолчанию Москва, неизвестный пояс не сохраняется, «сегодня» клуба,
 * вью «Абонементов», рабочий день и тихие часы триггерных пушей — по поясу
 * клуба.
 *
 * Нужна база с полной схемой — как для db/knowledge-base.test.ts:
 *   bash db/test/build-schema.sh postgres://postgres@localhost:5432/base40_test
 *   TEST_SCHEMA_DATABASE_URL=postgres://postgres@localhost:5432/base40_test bun test db
 * Без переменной тесты пропускаются. Каждый сценарий откатывается.
 */
import { SQL } from "bun";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

const url = process.env.TEST_SCHEMA_DATABASE_URL;

type Tx = SQL;

class Rollback extends Error {}

describe.skipIf(!url)("часовой пояс клуба (база)", () => {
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

  async function studio(tx: Tx, tz?: string): Promise<string> {
    const [{ id }] = tz
      ? await tx`insert into studios (name, format, timezone) values ('Клуб', 'packages', ${tz}) returning id`
      : await tx`insert into studios (name, format) values ('Клуб', 'packages') returning id`;
    return id as string;
  }

  test("по умолчанию — Москва, неизвестный пояс не сохраняется", async () => {
    await scenario(async (tx) => {
      const s = await studio(tx);
      const [{ timezone, tz }] =
        await tx`select timezone, studio_tz(id) as tz from studios where id = ${s}`;
      expect(timezone).toBe("Europe/Moscow");
      expect(tz).toBe("Europe/Moscow");
      expect(await failure(tx, () => tx`update studios set timezone = 'Moon/Base' where id = ${s}`)).toContain(
        "Неизвестный часовой пояс",
      );
      await tx`update studios set timezone = 'Asia/Vladivostok' where id = ${s}`;
      const [{ tz: v }] = await tx`select studio_tz(${s}) as tz`;
      expect(v).toBe("Asia/Vladivostok");
      // Нет клуба — пояс сети.
      const [{ tz: none }] = await tx`select studio_tz(null) as tz`;
      expect(none).toBe("Europe/Moscow");
    });
  });

  test("«сегодня» клуба — по его поясу", async () => {
    await scenario(async (tx) => {
      // 23:30 по Москве — во Владивостоке уже следующий день (+7 часов).
      await tx`set local timezone = 'UTC'`;
      const msk = await studio(tx);
      const vvo = await studio(tx, "Asia/Vladivostok");
      const [r] = await tx`
        select (studio_today(${msk}::uuid))::text as msk,
               (studio_today(${vvo}::uuid))::text as vvo,
               ((now() at time zone 'Europe/Moscow')::date)::text as msk_expected,
               ((now() at time zone 'Asia/Vladivostok')::date)::text as vvo_expected`;
      expect(r.msk).toBe(r.msk_expected);
      expect(r.vvo).toBe(r.vvo_expected);
      const [{ local }] = await tx`
        select to_char(push_trigger_reminder_at('2026-12-20 10:00+00'::timestamptz, 3, 'Asia/Vladivostok')
                       at time zone 'Asia/Vladivostok', 'HH24:MI') as local`;
      // Занятие в 20:00 по Владивостоку: за 3 часа — 17:00, днём, как есть.
      expect(local).toBe("17:00");
      const [{ night }] = await tx`
        select to_char(push_trigger_reminder_at('2026-12-19 22:30+00'::timestamptz, 3, 'Asia/Vladivostok')
                       at time zone 'Asia/Vladivostok', 'HH24:MI') as night`;
      // Занятие в 08:30 по Владивостоку: за 3 часа — 05:30 ночью, уходит накануне в 21:00.
      expect(night).toBe("21:00");
      const [{ when }] = await tx`
        select push_trigger_when(now() + interval '1 hour', 'ru', now(), 'Asia/Vladivostok') as when`;
      expect(when).toMatch(/^(сегодня|завтра) в \d\d:\d\d$/);
    });
  });

  test("рабочий день — по поясу клуба", async () => {
    await scenario(async (tx) => {
      const s = await studio(tx, "Asia/Kamchatka");
      const [{ id: section }] =
        await tx`insert into workday_sections (studio_id, title) values (${s}, 'Утро') returning id`;
      const [{ id: item }] =
        await tx`insert into workday_items (section_id, title) values (${section}, 'Открыть клуб') returning id`;
      const [{ day, expected }] = await tx`
        insert into workday_checks (item_id) values (${item})
        returning day::text as day, ((now() at time zone 'Asia/Kamchatka')::date)::text as expected`;
      expect(day).toBe(expected);
      const [{ today }] = await tx`select workday_today_in(${s})::text as today`;
      expect(today).toBe(expected);
    });
  });

  test("тексты пушей о рассрочке — в рублях (club_43)", async () => {
    const [{ n }] = await db`
      select count(*)::int as n from push_triggers
       where title like '%₾%' or message like '%₾%' or translations::text like '%₾%'`;
    expect(n).toBe(0);
    const [{ msg }] = await db`
      select message as msg from push_triggers where key = 'installment_due' limit 1`;
    expect(msg).toContain("₽");
  });
});
