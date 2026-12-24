/**
 * Тесты db/migrations/2026-12-24_zzzz_portal_speed_lists.sql: «Абонементы»,
 * «Заявки», «Обратная связь» и NPS считает база — только по своим клубам;
 * политики в виде initplan пускают тех же, что раньше.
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

describe.skipIf(!url)("списки и сводки клуба (база)", () => {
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

  async function staff(tx: Tx, studio: string, name: string): Promise<string> {
    await tx`set local session_replication_role = replica`;
    const [{ id }] =
      await tx`insert into auth.users (email) values (${`u-${crypto.randomUUID()}@example.com`}) returning id`;
    await tx`set local session_replication_role = origin`;
    await tx`insert into user_roles (user_id, studio_id, role) values (${id}, ${studio}, 'admin'::app_role)`;
    await tx`insert into profiles (id, studio_id, full_name, email) values (${id}, ${studio}, ${name}, 'x@example.com')
             on conflict (id) do update set full_name = excluded.full_name`;
    return id as string;
  }
  // Подписочный и пакетный клубы — разные базы клиентов: чужое не видно.
  async function studio(tx: Tx, name: string, format = "subscription"): Promise<string> {
    const [{ id }] = await tx`insert into studios (name, format) values (${name}, ${format}) returning id`;
    return id as string;
  }
  async function client(tx: Tx, studioId: string, name: string): Promise<string> {
    const [{ id }] =
      await tx`insert into clients (studio_id, first_name, full_name) values (${studioId}, ${name}, ${name}) returning id`;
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

  test("«Заявки»: карточка клиента в строке, чужой клуб не виден", async () => {
    await scenario(async (tx) => {
      const [a, b] = [await studio(tx, "А"), await studio(tx, "Б")];
      const [ua, ub] = [await staff(tx, a, "Анна"), await staff(tx, b, "Борис")];
      const c = await client(tx, a, "Вера");
      await tx`insert into client_requests (studio_id, client_id, kind) values (${a}, ${c}, 'personal')`;

      await as(tx, ua);
      const rows = await tx`select client, is_done, studio_name from client_requests_list`;
      expect(rows).toHaveLength(1);
      expect(rows[0].client.first_name).toBe("Вера");
      expect(rows[0].is_done).toBe(false);
      expect(rows[0].studio_name).toBe("А");

      await as(tx, ub);
      expect(await tx`select 1 from client_requests_list`).toHaveLength(0);
    });
  });

  test("«Обратная связь»: порядок оценок и тем, чужой клуб не виден", async () => {
    await scenario(async (tx) => {
      const [a, b] = [await studio(tx, "А"), await studio(tx, "Б")];
      const [ua, ub] = [await staff(tx, a, "Анна"), await staff(tx, b, "Борис")];
      for (const mood of ["positive", "negative", "neutral"])
        await tx`insert into feedback (studio_id, topic, message, mood) values (${a}, 'other', ${mood}, ${mood})`;

      await as(tx, ua);
      const rows = await tx`select message from feedback_list where studio_id = ${a} order by mood_rank`;
      expect(rows.map((r) => r.message)).toEqual(["negative", "neutral", "positive"]);

      await as(tx, ub);
      expect(await tx`select 1 from feedback_list where studio_id = ${a}`).toHaveLength(0);
    });
  });

  test("NPS: категории и сводка по месяцам — только своих клубов", async () => {
    await scenario(async (tx) => {
      const [a, b] = [await studio(tx, "А"), await studio(tx, "Б")];
      const [ua, ub] = [await staff(tx, a, "Анна"), await staff(tx, b, "Борис")];
      const add = (score: number, ago: string) =>
        tx`insert into nps_responses (studio_id, score, client_name, survey_type, created_at)
           values (${a}, ${score}, 'Вера', 'first_month', now() - ${ago}::interval)`;
      for (const score of [10, 9, 8, 3]) await add(score, "0");
      await add(2, "2 years");

      await as(tx, ua);
      const list = await tx`select score, category from nps_responses_list where studio_id = ${a} order by score`;
      expect(list.map((r) => [r.score, r.category])).toEqual([
        [2, 0],
        [3, 0],
        [8, 1],
        [9, 2],
        [10, 2],
      ]);
      const [{ stats }] = await tx`select nps_response_stats(array[${a}, ${b}]::uuid[], 'Europe/Moscow') as stats`;
      const mine = stats.filter((r: { studio_id: string }) => r.studio_id === a);
      const now = mine.find((r: { month: string | null }) => r.month !== null);
      const old = mine.find((r: { month: string | null }) => r.month === null);
      expect([now.promoters, now.passives, now.detractors]).toEqual([2, 1, 1]);
      expect(old.detractors).toBe(1);
      // Неизвестный пояс — не ошибка.
      const [{ ok }] = await tx`select jsonb_typeof(nps_response_stats(array[${a}]::uuid[], 'Нет/Такого')) as ok`;
      expect(ok).toBe("array");

      await as(tx, ub);
      const [{ other }] = await tx`select nps_response_stats(array[${a}]::uuid[], 'Europe/Moscow') as other`;
      expect(other.filter((r: { studio_id: string }) => r.studio_id === a)).toEqual([]);
    });
  });

  test("показы опросов складываются по клубам", async () => {
    await scenario(async (tx) => {
      const [a, b] = [await studio(tx, "А"), await studio(tx, "Б")];
      const ua = await staff(tx, a, "Анна");
      await tx`insert into user_roles (user_id, studio_id, role) values (${ua}, ${b}, 'admin'::app_role)`;
      const c = await studio(tx, "В");
      await tx`set local session_replication_role = replica`;
      for (const s of [a, b, c])
        await tx`insert into nps_survey_prompts (user_id, studio_id, survey_type, occasion) values (${crypto.randomUUID()}, ${s}, 'first_month', 'тест')`;
      await tx`set local session_replication_role = origin`;

      await as(tx, ua);
      const rows = await tx`select survey_type, shown::int from nps_prompt_stats_for(array[${a}, ${b}, ${c}]::uuid[])`;
      expect(rows.map((r) => [r.survey_type, r.shown])).toEqual([["first_month", 2]]);
    });
  });

  test("очередь продлений: true — когда статусы поменялись, чужие клубы пропускаются", async () => {
    await scenario(async (tx) => {
      const own = await studio(tx, "Пакетный", "packages");
      const alien = await studio(tx, "Чужой");
      const ua = await staff(tx, own, "Анна");
      const c = await client(tx, own, "Вера");
      const [{ id: m }] = await tx`
        insert into memberships (studio_id, name, kind, price, duration_days, visits_count)
        values (${own}, '8 тренировок', 'package', 1000, 30, 8) returning id`;
      for (const kind of ["new", "renewal"])
        await tx`insert into sales (studio_id, client_id, membership_id, total_amount, sold_at, sale_kind)
                 values (${own}, ${c}, ${m}, 1000, current_date, ${kind})`;
      const status = async () =>
        (await tx`select status from client_memberships where client_id = ${c} order by created_at, status`)
          .map((r) => r.status)
          .sort();
      expect(await status()).toEqual(["active", "pending"]);

      await as(tx, ua);
      const [{ r: idle }] = await tx`select packages_settle_studios(array[${own}, ${alien}]::uuid[]) as r`;
      expect(idle).toBe(false);

      // Срок первого вышел, продление всё ещё ждёт.
      await asServer(tx);
      await tx`set local session_replication_role = replica`;
      await tx`update client_memberships
                  set starts_on_first_visit = false, started_at = now() - interval '40 days',
                      ends_at = current_date - 5
                where client_id = ${c} and status = 'active'`;
      await tx`set local session_replication_role = origin`;
      await as(tx, ua);
      const [{ r: none }] = await tx`select packages_settle_studios(array[${alien}]::uuid[]) as r`;
      expect(none).toBe(false);
      const [{ r: moved }] = await tx`select packages_settle_studios(array[${own}]::uuid[]) as r`;
      expect(moved).toBe(true);
      expect(await status()).toEqual(["active", "expired"]);
    });
  });

  test("«Абонементы»: состояние платежей — как раньше", async () => {
    await scenario(async (tx) => {
      const own = await studio(tx, "Пакетный", "packages");
      const ua = await staff(tx, own, "Анна");
      const c = await client(tx, own, "Вера");
      const [{ id: m }] = await tx`
        insert into memberships (studio_id, name, kind, price, duration_days, visits_count)
        values (${own}, '8 тренировок', 'package', 1000, 30, 8) returning id`;
      const sale = async (parts: { due: number; paid: boolean }[]) => {
        const [{ id }] = await tx`insert into sales (studio_id, client_id, membership_id, total_amount, sold_at)
                                  values (${own}, ${c}, ${m}, 1000, current_date) returning id`;
        for (const p of parts)
          await tx`insert into sale_installments (sale_id, due_date, amount, paid)
                   values (${id}, current_date + ${p.due}::int, 500, ${p.paid})`;
        return id as string;
      };
      const expected = new Map([
        [await sale([]), "paid"],
        [await sale([{ due: 0, paid: true }]), "paid"],
        [await sale([{ due: -10, paid: false }]), "overdue"],
        [await sale([{ due: 200, paid: false }]), "pending"],
      ]);
      await as(tx, ua);
      const rows = await tx`select id, payment_state from client_packages_list where client_id = ${c}`;
      expect(rows).toHaveLength(4);
      for (const r of rows) expect(r.payment_state).toBe(expected.get(r.id));
    });
  });

  test("касса, смены и возвраты чужого клуба не видны", async () => {
    await scenario(async (tx) => {
      const [a, b] = [await studio(tx, "А"), await studio(tx, "Б")];
      const [ua, ub] = [await staff(tx, a, "Анна"), await staff(tx, b, "Борис")];
      await as(tx, ua);
      const [{ id }] = await tx`insert into cash_operations (studio_id, kind, category, comment, amount) values (${a}, 'income', 'Прочее', '', 100) returning id`;
      expect(await tx`select 1 from cash_operations where id = ${id}`).toHaveLength(1);
      await as(tx, ub);
      expect(await tx`select 1 from cash_operations where id = ${id}`).toHaveLength(0);
      expect(await tx`delete from cash_operations where id = ${id} returning id`).toHaveLength(0);
      let denied = false;
      try {
        await tx.savepoint(
          (sp) => sp`insert into cash_operations (studio_id, kind, category, comment, amount) values (${a}, 'income', 'Прочее', '', 1)`,
        );
      } catch {
        denied = true;
      }
      expect(denied).toBe(true);
    });
  });
});
