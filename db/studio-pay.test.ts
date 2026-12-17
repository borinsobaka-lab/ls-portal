/**
 * Прогрессивная ставка тренера — оплата групповых по числу людей и бонус
 * тренеру пробного (db/migrations/2026-12-17_zzzzz_club_29_trainer_progressive_pay.sql;
 * первая версия, по клубу, — 2026-12-17_zzzzz_club_16_studio_per_person_pay.sql): схемы
 * тренера, расчёт строк payroll_lines, 5 % тренеру при продаже не идёт.
 *
 *   bash db/test/build-schema.sh postgres://postgres@localhost:5432/base40_test
 *   TEST_SCHEMA_DATABASE_URL=postgres://postgres@localhost:5432/base40_test bun test db
 *
 * Без переменной тесты пропускаются; сценарии откатываются.
 */
import { SQL } from "bun";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

const url = process.env.TEST_SCHEMA_DATABASE_URL;

type Tx = SQL;

class Rollback extends Error {}

describe.skipIf(!url)("оплата групповых по числу людей (база)", () => {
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
        // Зарплаты считают дни по Тбилиси: current_date в сценариях — тот же день
        // (иначе вечером по UTC «сегодняшние» занятия уходили в завтра).
        await tx`set local time zone 'Europe/Moscow'`;
        await fn(tx as unknown as Tx);
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    }
  }

  const BONUSES = JSON.stringify([
    { from: 7, amount: 5 },
    { from: 10, amount: 10 },
  ]);

  type Club = { studio: string; coach: string; mat: string; trx: string; other: string };

  /**
   * Клуб с владельцем-вызывающим, тренером, тремя тренировками и схемами
   * тренера «Коврик» (по умолчанию) и TRX; format — формат оплаты тренера.
   */
  async function club(tx: Tx, format: "classic" | "progressive" = "progressive"): Promise<Club> {
    const [{ id: studio }] = await tx`
      insert into studios (name, format) values ('Палиашвили', 'packages') returning id`;
    await tx`set local session_replication_role = replica`;
    const [{ id: uid }] = await tx`
      insert into auth.users (email) values (${`owner-${studio}@example.com`}) returning id`;
    await tx`set local session_replication_role = origin`;
    await tx`insert into user_roles (user_id, studio_id, role) values (${uid}, ${studio}, 'owner')`;
    await tx`select set_config('request.jwt.claim.sub', ${uid}::text, true)`;

    const [{ id: coach }] = await tx`
      insert into trainers (full_name, role) values ('Тренер', 'trainer') returning id`;
    await tx`insert into trainer_studios (trainer_id, studio_id) values (${coach}, ${studio})`;
    await tx`
      insert into trainer_pay_rates
        (trainer_id, group_training_enabled, group_training_rate, pay_format, trial_sale_bonus)
      values (${coach}, true, 30, ${format}, 10)`;
    const workout = async (name: string) => {
      const [{ id }] = await tx`
        insert into workouts (studio_id, name) values (${studio}, ${name}) returning id`;
      return id as string;
    };
    const mat = await workout("Стретчинг");
    const trx = await workout("TRX");
    const other = await workout("Пилатес");

    // Суммы заполнены у тренера всегда — действуют только на прогрессивной ставке.
    await tx`
      insert into trainer_pay_schemes (trainer_id, name, is_default, min_amount, min_up_to, per_person, bonuses)
      values (${coach}, 'Обычная группа', true, 15, 3, 4, (${BONUSES}::text)::jsonb)`;
    const [{ id: trxScheme }] = await tx`
      insert into trainer_pay_schemes (trainer_id, name, min_amount, min_up_to, per_person, bonuses)
      values (${coach}, 'TRX', 15, 3, 6, (${BONUSES}::text)::jsonb) returning id`;
    await tx`insert into trainer_pay_scheme_workouts (scheme_id, workout_id) values (${trxScheme}, ${trx})`;
    return { studio, coach, mat, trx, other };
  }

  /** Прошедшее групповое занятие тренера с attended «Посетил» и noShow «Не пришёл». */
  async function lesson(tx: Tx, c: Club, workout: string, attended: number, noShow = 0) {
    const [{ id: e }] = await tx`
      insert into schedule_entries (studio_id, workout_id, kind, starts_at, ends_at)
      values (${c.studio}, ${workout}, 'group', now() - interval '3 hours', now() - interval '2 hours')
      returning id`;
    await tx`insert into schedule_entry_trainers (entry_id, trainer_id) values (${e}, ${c.coach})`;
    // Статусы ставим без триггеров списания: в этих тестах важен только подсчёт людей.
    await tx`set local session_replication_role = replica`;
    for (let i = 0; i < attended + noShow; i++) {
      const [{ id: cl }] = await tx`
        insert into clients (studio_id, first_name, last_name, full_name)
        values (${c.studio}, 'К', ${String(i)}, ${`К ${i}`})
        returning id`;
      await tx`
        insert into schedule_bookings (studio_id, entry_id, client_id, status)
        values (${c.studio}, ${e}, ${cl}, ${i < attended ? "attended" : "no_show"})`;
    }
    await tx`set local session_replication_role = origin`;
    return e as string;
  }

  async function lessonsPay(tx: Tx, c: Club) {
    const [{ sum }] = await tx`
      select coalesce(sum(amount), 0)::numeric as sum
        from payroll_lines(current_date - 1, current_date)
       where trainer_id = ${c.coach} and kind = 'group'`;
    return Number(sum);
  }

  test("пример старшего тренера: TRX 2, 7, 5, 4, 3 человека", async () => {
    await scenario(async (tx) => {
      const c = await club(tx);
      for (const n of [2, 7, 5, 4, 3]) await lesson(tx, c, c.trx, n);
      // 15 + (42 + 5 за наполняемость) + 30 + 24 + 15
      expect(await lessonsPay(tx, c)).toBe(131);
    });
  });

  test("коврик: схема по умолчанию для тренировок без своей; считаются только «Посетил»", async () => {
    await scenario(async (tx) => {
      const c = await club(tx);
      await lesson(tx, c, c.mat, 3, 4); // 3 пришли, 4 не пришли → минимум 15
      await lesson(tx, c, c.other, 10); // 40 + 10
      expect(await lessonsPay(tx, c)).toBe(15 + 50);
    });
  });

  test("классическая ставка — ставка за групповую, хотя суммы прогрессивной заполнены", async () => {
    await scenario(async (tx) => {
      const c = await club(tx, "classic");
      await lesson(tx, c, c.trx, 7);
      expect(await lessonsPay(tx, c)).toBe(30);
    });
  });

  test("формат — тренера, не клуба: в одном клубе один по числу людей, другой по ставке", async () => {
    await scenario(async (tx) => {
      const c = await club(tx);
      const [{ id: classic }] = await tx`
        insert into trainers (full_name, role) values ('Классик', 'trainer') returning id`;
      await tx`insert into trainer_studios (trainer_id, studio_id) values (${classic}, ${c.studio})`;
      await tx`
        insert into trainer_pay_rates (trainer_id, group_training_enabled, group_training_rate)
        values (${classic}, true, 30)`;
      await lesson(tx, c, c.mat, 10);
      await lesson(tx, { ...c, coach: classic }, c.mat, 10);
      expect(await lessonsPay(tx, c)).toBe(50);
      expect(await lessonsPay(tx, { ...c, coach: classic })).toBe(30);
    });
  });

  test("прогрессивная без схем — ставка за групповую", async () => {
    await scenario(async (tx) => {
      const c = await club(tx);
      await tx`delete from trainer_pay_schemes where trainer_id = ${c.coach}`;
      await lesson(tx, c, c.trx, 7);
      expect(await lessonsPay(tx, c)).toBe(30);
    });
  });

  test("+10 ₾ тренеру пробного за абонемент после пробного, вместо 5 % тренеру при продаже", async () => {
    await scenario(async (tx) => {
      const c = await club(tx);
      const [{ id: client }] = await tx`
        insert into clients (studio_id, first_name, last_name) values (${c.studio}, 'Анна', 'Пробная')
        returning id`;
      const [{ id: trial }] = await tx`
        insert into memberships (studio_id, name, kind, visits_count, duration_days, price)
        values (${c.studio}, 'Пробное', 'trial', 1, 30, 20) returning id`;
      const [{ id: pack }] = await tx`
        insert into memberships (studio_id, name, kind, visits_count, duration_days, price)
        values (${c.studio}, 'Пакет 8', 'package', 8, 30, 200) returning id`;
      await tx`
        insert into sales (studio_id, client_id, membership_id, total_amount, sold_at, sale_kind)
        values (${c.studio}, ${client}, ${trial}, 20, current_date - 1, 'trial')`;
      const [{ id: e }] = await tx`
        insert into schedule_entries (studio_id, workout_id, kind, starts_at, ends_at)
        values (${c.studio}, ${c.mat}, 'group', now() - interval '26 hours', now() - interval '25 hours')
        returning id`;
      await tx`insert into schedule_entry_trainers (entry_id, trainer_id) values (${e}, ${c.coach})`;
      const [{ id: b }] = await tx`
        insert into schedule_bookings (studio_id, entry_id, client_id, status)
        values (${c.studio}, ${e}, ${client}, 'booked') returning id`;
      await tx`update schedule_bookings set status = 'attended' where id = ${b}`;

      // Купила пакет — тренер при продаже тот же, но 5 % ему не идут.
      await tx`
        insert into sales (studio_id, client_id, membership_id, total_amount, sold_at, sale_kind, trainer_id)
        values (${c.studio}, ${client}, ${pack}, 200, current_date, 'new', ${c.coach})`;
      // Вторая покупка — бонус один на клиента.
      await tx`
        insert into sales (studio_id, client_id, membership_id, total_amount, sold_at, sale_kind)
        values (${c.studio}, ${client}, ${pack}, 200, current_date, 'renewal')`;

      const rows = await tx`
        select kind, units, amount::numeric as amount
          from payroll_lines(current_date - 2, current_date)
         where trainer_id = ${c.coach} and kind in ('trial_bonus', 'sale')`;
      expect(rows.map((r: { kind: string; amount: string }) => [r.kind, Number(r.amount)])).toEqual(
        [["trial_bonus", 10]],
      );
    });
  });

  test("классическая ставка: бонуса за пробное нет, 5 % тренеру при продаже идут", async () => {
    await scenario(async (tx) => {
      const c = await club(tx, "classic");
      const [{ id: client }] = await tx`
        insert into clients (studio_id, first_name, last_name) values (${c.studio}, 'Анна', 'Пробная')
        returning id`;
      const [{ id: trial }] = await tx`
        insert into memberships (studio_id, name, kind, visits_count, duration_days, price)
        values (${c.studio}, 'Пробное', 'trial', 1, 30, 20) returning id`;
      const [{ id: pack }] = await tx`
        insert into memberships (studio_id, name, kind, visits_count, duration_days, price)
        values (${c.studio}, 'Пакет 8', 'package', 8, 30, 200) returning id`;
      await tx`
        insert into sales (studio_id, client_id, membership_id, total_amount, sold_at, sale_kind)
        values (${c.studio}, ${client}, ${trial}, 20, current_date - 1, 'trial')`;
      const [{ id: e }] = await tx`
        insert into schedule_entries (studio_id, workout_id, kind, starts_at, ends_at)
        values (${c.studio}, ${c.mat}, 'group', now() - interval '26 hours', now() - interval '25 hours')
        returning id`;
      await tx`insert into schedule_entry_trainers (entry_id, trainer_id) values (${e}, ${c.coach})`;
      const [{ id: b }] = await tx`
        insert into schedule_bookings (studio_id, entry_id, client_id, status)
        values (${c.studio}, ${e}, ${client}, 'booked') returning id`;
      await tx`update schedule_bookings set status = 'attended' where id = ${b}`;

      // Купила пакет — тренер при продаже получает свои 5 %.
      await tx`
        insert into sales (studio_id, client_id, membership_id, total_amount, sold_at, sale_kind, trainer_id)
        values (${c.studio}, ${client}, ${pack}, 200, current_date, 'new', ${c.coach})`;
      // Вторая покупка — бонус один на клиента.
      await tx`
        insert into sales (studio_id, client_id, membership_id, total_amount, sold_at, sale_kind)
        values (${c.studio}, ${client}, ${pack}, 200, current_date, 'renewal')`;

      const rows = await tx`
        select kind, units, amount::numeric as amount
          from payroll_lines(current_date - 2, current_date)
         where trainer_id = ${c.coach} and kind in ('trial_bonus', 'sale')`;
      expect(rows.map((r: { kind: string; amount: string }) => [r.kind, Number(r.amount)])).toEqual(
        [["sale", 200]],
      );
    });
  });

  test("занятия по одному и кто был — как в «Зарплатах»; чужому сотруднику — отказ", async () => {
    await scenario(async (tx) => {
      const c = await club(tx);
      const e = await lesson(tx, c, c.trx, 7, 2);
      await lesson(tx, c, c.mat, 2);
      const rows = await tx`
        select entry_id, workout_name, studio_name, people, no_show, unmarked, amount::numeric as amount
          from payroll_lessons(${c.coach}, current_date - 1, current_date)`;
      expect(rows.length).toBe(2);
      const trx = rows.find((r: { entry_id: string }) => r.entry_id === e)!;
      expect([trx.workout_name, trx.people, trx.no_show, trx.unmarked, Number(trx.amount)]).toEqual(
        ["TRX", 7, 2, 0, 47],
      );
      const total = rows.reduce((sum: number, r: { amount: string }) => sum + Number(r.amount), 0);
      expect(total).toBe(await lessonsPay(tx, c));

      const people = await tx`select status from payroll_lesson_clients(${c.coach}, ${e})`;
      expect(people.map((p: { status: string }) => p.status)).toEqual([
        ...Array(7).fill("attended"),
        ...Array(2).fill("no_show"),
      ]);

      // Сотрудник другого клуба зарплату этого тренера не ведёт.
      await tx`set local session_replication_role = replica`;
      const [{ id: stranger }] = await tx`
        insert into auth.users (email) values ('stranger-pay@example.com') returning id`;
      await tx`set local session_replication_role = origin`;
      await tx`select set_config('request.jwt.claim.sub', ${stranger}::text, true)`;
      await tx`savepoint s`;
      let denied = false;
      try {
        await tx`select * from payroll_lessons(${c.coach}, current_date - 1, current_date)`;
      } catch {
        denied = true;
      }
      await tx`rollback to savepoint s`;
      expect(denied).toBe(true);
    });
  });
});
