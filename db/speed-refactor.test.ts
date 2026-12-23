/**
 * Тесты скоростных правок (db/migrations/2026-12-23_portal_speed_refactor.sql):
 * поведение прежнее — курсы по роли портала для одного человека те же, что в
 * общем расчёте; часовые пояса; «Мой план» берёт кандидатов от человека;
 * чужой личный календарь не в списке; индексы и JIT.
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

describe.skipIf(!url)("скоростные правки 2026-12-23 (база)", () => {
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
  async function studioOf(tx: Tx): Promise<string> {
    const [{ id }] = await tx`insert into studios (name, format) values ('Тест', 'packages') returning id`;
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

  test("курсы по роли портала: расчёт для одного человека совпадает с общим", async () => {
    await scenario(async (tx) => {
      const studio = await studioOf(tx);
      const a = await staff(tx, studio, "Анна");
      const b = await staff(tx, studio, "Борис");
      const [{ id: role }] = await tx`insert into access_roles (name) values ('Тест скорости') returning id`;
      // Анна — человек портала с ролью; Борис — сотрудник клуба вне модели ролей.
      await tx`insert into portal_users (user_id, user_type) values (${a}, 'service')
               on conflict (user_id) do nothing`;
      await tx`insert into access_assignments (role_id, subject_type, user_id, scope_type)
               values (${role}, 'user', ${a}, 'all')`;
      await tx`select access_flush()`;
      const [{ id: byRole }] =
        await tx`insert into acad_courses (title, status) values ('По роли', 'published') returning id`;
      const [{ id: byUser }] =
        await tx`insert into acad_courses (title, status) values ('Лично', 'published') returning id`;
      await tx`insert into acad_assignments (course_id, subject_type, access_role_id, due_days)
               values (${byRole}, 'access_role', ${role}, 7)`;
      await tx`insert into acad_assignments (course_id, subject_type, user_id) values (${byUser}, 'user', ${b})`;

      for (const u of [a, b]) {
        const one = await tx`select x::text as row from acad_pairs(null, ${u}) x order by 1`;
        const all = await tx`select x::text as row from acad_pairs(null, null) x where x.user_id = ${u} order by 1`;
        expect(one.map((r) => r.row)).toEqual(all.map((r) => r.row));
      }
      const [{ ids: forA }] = await tx`select acad_user_course_ids(${a}) as ids`;
      const [{ ids: forB }] = await tx`select acad_user_course_ids(${b}) as ids`;
      expect(forA).toEqual([byRole]);
      expect(forB).toEqual([byUser]);

      await as(tx, a);
      const [{ r }] = await tx`select acad_access() as r`;
      expect(r && typeof r === "object").toBe(true);
    });
  });

  test("часовой пояс: известный — да, выдуманный и пустой — нет; таблица закрыта браузеру", async () => {
    await scenario(async (tx) => {
      const [{ ok, bad, empty }] = await tx`
        select portal_tz_valid('Asia/Yekaterinburg') as ok, portal_tz_valid('Mars/Olympus') as bad,
               portal_tz_valid('') as empty`;
      expect(ok).toBe(true);
      expect(bad).toBe(false);
      expect(empty).toBe(false);
      const [{ n }] = await tx`select count(*)::int as n from portal_tz_names`;
      expect(n).toBeGreaterThan(300);
      const [{ can }] = await tx`select has_table_privilege('authenticated', 'public.portal_tz_names', 'select') as can`;
      expect(can).toBe(false);
    });
  });

  test("«Мой план»: свои задачи и добавленные видимые — на доске, невидимые — нет", async () => {
    await scenario(async (tx) => {
      const studio = await studioOf(tx);
      const a = await staff(tx, studio, "Анна Постановщик");
      const b = await staff(tx, studio, "Борис Исполнитель");
      const d = await staff(tx, studio, "Глеб Посторонний");
      await as(tx, a);
      const mk = async (title: string, assignee: string) => {
        const [{ r }] = await tx`select task_create(${{ title, assignees: [assignee] }}::jsonb) as r`;
        return (r as { tasks: { id: string; number: number }[] }).tasks[0];
      };
      const mine = await mk("Моя", b);
      const seen = await mk("Вижу как постановщик", b);
      const alien = await mk("Чужая", b);
      const done = await mk("Сделанная", b);
      await as(tx, b);
      await tx`select task_set_status(${done.id}, 'complete')`;

      await asServer(tx);
      // «Добавлена вручную»: постановщику — видимая, постороннему — невидимая.
      await tx`insert into task_plan_items (user_id, task_id, added) values (${a}, ${seen.id}, true)`;
      await tx`insert into task_plan_items (user_id, task_id, added) values (${d}, ${alien.id}, true)`;

      const titles = async (u: string) => {
        await as(tx, u);
        const [{ p }] = await tx`select task_plan_get() as p`;
        return (p as { cards: { task: { title: string } }[] }).cards.map((c) => c.task.title).sort();
      };
      expect(await titles(b)).toEqual(["Вижу как постановщик", "Моя", "Сделанная", "Чужая"].sort());
      expect(await titles(a)).toEqual(["Вижу как постановщик"]);
      expect(await titles(d)).toEqual([]);

      await as(tx, b);
      const [{ p }] = await tx`select task_plan_done(0, 10) as p`;
      const cards = (p as { cards: { task: { id: string } }[]; has_more: boolean }).cards;
      expect(cards.map((c) => c.task.id)).toEqual([done.id]);
      expect(mine.id).toBeTruthy();
    });
  });

  test("список календарей: свой личный есть, чужого личного нет", async () => {
    await scenario(async (tx) => {
      const studio = await studioOf(tx);
      const a = await staff(tx, studio, "Анна");
      const b = await staff(tx, studio, "Борис");
      await as(tx, b);
      await tx`select cal_calendars_list()`;
      await as(tx, a);
      const [{ r }] = await tx`select cal_calendars_list() as r`;
      const list = r as { kind: string; owner_id?: string | null }[];
      expect(list.filter((c) => c.kind === "personal").length).toBe(1);
      await asServer(tx);
      const [{ n }] = await tx`select count(*)::int as n from cal_calendars where kind = 'personal'
                                and owner_id in (${a}, ${b})`;
      expect(n).toBe(2);
    });
  });

  test("индексы и настройки функций на месте", async () => {
    const rows = await db`select indexname from pg_indexes where schemaname = 'public'`;
    const names = new Set(rows.map((r) => r.indexname as string));
    for (const want of [
      "chat_pins_message_idx",
      "chat_messages_files_idx",
      "chat_messages_links_idx",
      "notif_items_feed_idx",
      "portal_email_deliveries_notif_idx",
      "messenger_deliveries_notif_idx",
      "tasks_stage_idx",
      "cal_events_single_ends_idx",
    ]) {
      expect(names.has(want)).toBe(true);
    }
    expect(names.has("chat_messages_mentions_idx")).toBe(false);
    expect(names.has("schedule_bookings_charged_cm_idx")).toBe(false);
    const cfg = await db`
      select proname, proconfig from pg_proc
       where pronamespace = 'public'::regnamespace and proname in ('cal_tick', 'cal_events_range')`;
    for (const f of cfg) {
      expect((f.proconfig as string[]).some((c) => c === "jit=off")).toBe(true);
    }
    expect(cfg.length).toBe(2);
  });
});
