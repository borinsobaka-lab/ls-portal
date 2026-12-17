/**
 * Тесты уведомлений в Telegram и MAX
 * (db/migrations/2026-12-17_zzzz_messenger_notifications.sql): уведомление
 * подключённому человеку встаёт в очередь бота (с «кто», если его не видно),
 * не уходит выключенному виду, смотрящему на портал, остановившему бота и при
 * выключенном боте; в тишину — без звука; продолжение пачки — тоже уходит.
 * Ссылка входа одноразовая, проверочное — раз в минуту, обзор — только
 * администратору портала. Переписки через бота больше нет.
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

describe.skipIf(!url)("уведомления в Telegram и MAX (база)", () => {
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
    await tx`reset role`;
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
  async function service(tx: Tx) {
    await tx`reset role`;
    await tx`select set_config('request.jwt.claim.sub', '', true)`;
    await tx`set local role service_role`;
  }
  async function fails(tx: Tx, run: () => Promise<unknown>, code: string) {
    await tx`savepoint s`;
    let err = "";
    try {
      await run();
    } catch (e) {
      err = String((e as Error).message);
    }
    await tx`rollback to savepoint s`;
    expect(err).toContain(code);
  }
  async function setup(tx: Tx) {
    const [{ id: studio }] =
      await tx`insert into studios (name, format) values ('Тест', 'packages') returning id`;
    const boss = await staff(tx, studio, "Анна УК");
    const owner = await staff(tx, studio, "Борис Собственник");
    const other = await staff(tx, studio, "Вера Без бота");
    await tx`reset role`;
    await tx`update messenger_bots set enabled = true, token_cipher = 'x', bot_username = 'lfp_bot'
              where messenger = 'telegram'`;
    await service(tx);
    const [{ id: account }] = await tx`select messenger_link_account('telegram', ${owner}::uuid,
      '111', '111', 'boris', 'Борис', 'email') as id`;
    return { studio, boss, owner, other, account: account as string };
  }
  async function send(tx: Tx, user: string, kind: string, title: string, actor: string | null, group: string | null = null) {
    await service(tx);
    await tx`select notif_send(${user}::uuid, ${kind}, ${title}, 'Текст', '/tasks/1', ${actor}::uuid, ${group})`;
  }
  async function queue(tx: Tx) {
    await tx`reset role`;
    return tx`select user_id, account_id, kind, title, body, url, silent, status
                from messenger_deliveries order by id`;
  }

  test("уведомление — в очередь бота подключённому; правила как у почты", async () => {
    await scenario(async (tx) => {
      const { boss, owner, other, account } = await setup(tx);

      await send(tx, owner, "task.assigned", "Новая задача", boss);
      await send(tx, other, "task.assigned", "Новая задача", boss);
      let rows = await queue(tx);
      expect(rows.length).toBe(1);
      expect(rows[0].account_id).toBe(account);
      expect(rows[0].body).toBe("Текст\nАнна УК");
      expect(rows[0].url).toBe("/tasks/1");
      expect(rows[0].silent).toBe(false);

      // Продолжение пачки (чат) — тоже уходит, в отличие от письма.
      await tx`delete from messenger_deliveries`;
      await send(tx, owner, "chat.direct", "Анна УК", boss, "chat:1");
      await send(tx, owner, "chat.direct", "Анна УК", boss, "chat:1");
      rows = await queue(tx);
      expect(rows.length).toBe(2);
      expect(rows[0].body).toBe("Текст");

      // Вид выключен для мессенджера.
      await tx`delete from messenger_deliveries`;
      await as(tx, owner);
      const [{ s }] =
        await tx`select portal_settings_save(${{ prefs: { "task.assigned": { messenger: false, push: true } } }}::jsonb) as s`;
      expect(s.prefs["task.assigned"]).toEqual({ messenger: false, push: true });
      await send(tx, owner, "task.assigned", "Новая задача", boss);
      expect((await queue(tx)).length).toBe(0);

      // Тихие часы — без звука; смотрит на портал — не шлём.
      await tx`reset role`;
      await tx`update portal_user_settings set prefs = '{}'::jsonb, dnd_until = now() + interval '1 hour'
                where user_id = ${owner}`;
      await send(tx, owner, "task.assigned", "Новая задача", boss);
      rows = await queue(tx);
      expect(rows.length).toBe(1);
      expect(rows[0].silent).toBe(true);
      await tx`delete from messenger_deliveries`;
      await tx`insert into portal_presence (user_id, last_active_at) values (${owner}, now())`;
      await send(tx, owner, "task.assigned", "Новая задача", boss);
      expect((await queue(tx)).length).toBe(0);
      await tx`delete from portal_presence`;

      // Бот выключен — не шлём.
      await tx`update messenger_bots set enabled = false where messenger = 'telegram'`;
      await send(tx, owner, "task.assigned", "Новая задача", boss);
      expect((await queue(tx)).length).toBe(0);
      await tx`update messenger_bots set enabled = true where messenger = 'telegram'`;

      // Остановил бота: итог «blocked» помечает аккаунт, дальше — тишина.
      await send(tx, owner, "task.assigned", "Новая задача", boss);
      await service(tx);
      const claimed = await tx`select * from messenger_claim(10)`;
      expect(claimed.length).toBe(1);
      expect(claimed[0].chat).toBe("111");
      expect(claimed[0].messenger).toBe("telegram");
      await tx`select messenger_finish(${claimed[0].id}, false, 'blocked', true, null)`;
      await tx`reset role`;
      const [{ blocked_at }] = await tx`select blocked_at from messenger_accounts where id = ${account}`;
      expect(blocked_at).not.toBeNull();
      await tx`delete from messenger_deliveries`;
      await send(tx, owner, "task.assigned", "Новая задача", boss);
      expect((await queue(tx)).length).toBe(0);

      // Переписки через бота больше нет.
      const cols = await tx`select 1 from information_schema.columns
                             where table_name = 'chat_messages' and column_name = 'via'`;
      expect(cols.length).toBe(0);
    });
  });

  test("ссылка входа одноразовая; проверочное; обзор — администратору", async () => {
    await scenario(async (tx) => {
      const { other } = await setup(tx);
      await as(tx, other);
      await fails(tx, () => tx`select messenger_test()`, "messenger_not_linked");
      const [{ l }] = await tx`select messenger_link_start('telegram') as l`;
      expect(l.username).toBe("lfp_bot");
      await fails(tx, () => tx`select messenger_link_start('max')`, "messenger_off");
      await service(tx);
      const [{ u }] =
        await tx`select messenger_link_consume('telegram', ${l.token}, '222', '222', 'vera', 'Вера') as u`;
      expect(u).toBe(other);
      const [{ u: twice }] =
        await tx`select messenger_link_consume('telegram', ${l.token}, '333', '333', '', '') as u`;
      expect(twice).toBeNull();

      await as(tx, other);
      const [{ s }] = await tx`select messenger_status() as s`;
      expect(s.accounts[0].username).toBe("vera");
      expect(s.bots[0].username).toBe("lfp_bot");
      const [{ n }] = await tx`select messenger_test() as n`;
      expect(n).toBe(1);
      await fails(tx, () => tx`select messenger_test()`, "notif_test_rate_limit");
      await fails(tx, () => tx`select messenger_admin_overview()`, "forbidden");
      await fails(tx, () => tx`select * from messenger_deliveries`, "permission denied");

      await tx`select messenger_unlink('telegram')`;
      const [{ s: after }] = await tx`select messenger_status() as s`;
      expect(after.accounts).toEqual([]);
    });
  });
});
