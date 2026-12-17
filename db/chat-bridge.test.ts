/**
 * Тесты чатов ↔ Telegram и MAX (db/migrations/2026-12-17_zzz_chat_bridge.sql):
 * бота в группе включают владелец и админы; сообщение группы уходит в
 * очередь участникам, вошедшим в бота (кроме автора и «Уведомлений: нет»);
 * ответ из мессенджера — сообщение от имени человека с отметкой `via`,
 * повтор не задваивает, ответ свайпом цитирует нужное; правка и удаление —
 * в очередь; ссылка входа одноразовая; голос кнопкой; «заблокировал бота».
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

describe.skipIf(!url)("чаты ↔ Telegram и MAX (база)", () => {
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
    await tx`update chat_bridge_bots set enabled = true, token_cipher = 'x', bot_username = 'lfp_bot'
              where messenger = 'telegram'`;
    await as(tx, boss);
    const [{ id: chat }] =
      await tx`select chat_create_group('Клуб Сабуртало', ${[owner, other]}::uuid[], null) as id`;
    await service(tx);
    const [{ id: account }] = await tx`select chat_bridge_link_account('telegram', ${owner}::uuid,
      '111', '111', 'boris', 'Борис', 'email') as id`;
    return { studio, boss, owner, other, chat: chat as string, account: account as string };
  }
  async function outbox(tx: Tx) {
    await tx`reset role`;
    return tx`select account_id, message_id, action from chat_bridge_outbox order by id`;
  }

  test("включают владелец и админы; сообщение — в очередь вошедшим, кроме автора", async () => {
    await scenario(async (tx) => {
      const { boss, owner, other, chat, account } = await setup(tx);

      // Без бота в группе — ничего не уходит.
      await as(tx, boss);
      await tx`select chat_send(${chat}, ${{ type: "doc" }}::jsonb, 'до включения')`;
      expect(await outbox(tx)).toHaveLength(0);

      await as(tx, other);
      await fails(tx, () => tx`select chat_bridge_set(${chat}, true)`, "chat_admin_only");
      await as(tx, boss);
      await tx`select chat_bridge_set(${chat}, true)`;
      // Подключённому — уведомление о подключении чата.
      let rows = await outbox(tx);
      expect(rows.map((r) => r.action)).toEqual(["notice"]);
      await tx`delete from chat_bridge_outbox`;

      await as(tx, boss);
      const [{ m }] = await tx`select chat_send(${chat}, ${{ type: "doc" }}::jsonb, 'Привет') as m`;
      rows = await outbox(tx);
      expect(rows).toHaveLength(1);
      expect(rows[0].account_id).toBe(account);
      expect(rows[0].message_id).toBe(m.id);
      expect(m.via).toBeNull();

      // Участники с ботом видны в «Информации».
      await as(tx, other);
      const members = await tx`select * from chat_bridge_members(${chat})`;
      expect(members.map((r) => r.user_id)).toEqual([owner]);

      // «Уведомления: нет» — не уходит; автору — не уходит.
      await tx`reset role`;
      await tx`delete from chat_bridge_outbox`;
      await as(tx, owner);
      await tx`select chat_set_notify(${chat}, 'none')`;
      await as(tx, boss);
      await tx`select chat_send(${chat}, ${{ type: "doc" }}::jsonb, 'Тишина')`;
      expect(await outbox(tx)).toHaveLength(0);

      // Браузер отметку «через Telegram» не подделает.
      await as(tx, owner);
      await tx`select chat_set_notify(${chat}, 'all')`;
      const [{ m: own }] = await tx`select chat_send(${chat}, ${{ type: "doc" }}::jsonb, 'Сам') as m`;
      expect(own.via).toBeNull();
      expect(await outbox(tx)).toHaveLength(0);
    });
  });

  test("ответ из мессенджера: via, повтор, ответ свайпом, правка и удаление", async () => {
    await scenario(async (tx) => {
      const { boss, chat, account } = await setup(tx);
      await as(tx, boss);
      await tx`select chat_bridge_set(${chat}, true)`;
      const [{ m: first }] =
        await tx`select chat_send(${chat}, ${{ type: "doc" }}::jsonb, 'Как дела в клубе?') as m`;
      await service(tx);
      const claimed = await tx`select * from chat_bridge_claim(10) as j`;
      const send = claimed.map((r) => r.j).find((j) => j.action === "send");
      expect(send.message.author).toBe("Анна УК");
      expect(send.message.chat_title).toBe("Клуб Сабуртало");
      await tx`select chat_bridge_finish(${send.id}, true, null, ${[{ ext_id: "900", part: 0, kind: "text" }]}::jsonb)`;

      // Ответ свайпом на 900 → чат и цитата первого сообщения.
      const [{ c }] = await tx`select chat_bridge_reply_chat(${account}, '900') as c`;
      expect(c).toBe(chat);
      const [{ r }] = await tx`select chat_bridge_post(${account}, ${chat}, ${"Всё хорошо\nспасибо"},
        '[]'::jsonb, '900', '901') as r`;
      expect(r.via).toBe("telegram");
      expect(r.reply.seq).toBe(first.seq);
      expect(r.content.content).toHaveLength(2);
      // Повтор того же сообщения — то же сообщение.
      const [{ r: again }] = await tx`select chat_bridge_post(${account}, ${chat}, 'Всё хорошо',
        '[]'::jsonb, null, '901') as r`;
      expect(again.id).toBe(r.id);
      const [{ n }] = await tx`select count(*)::int as n from chat_messages where chat_id = ${chat} and via = 'telegram'`;
      expect(n).toBe(1);
      // Отметка не прилипает к следующим сообщениям транзакции.
      await as(tx, boss);
      const [{ m: next }] = await tx`select chat_send(${chat}, ${{ type: "doc" }}::jsonb, 'Ок') as m`;
      expect(next.via).toBeNull();

      // Правка из мессенджера.
      await service(tx);
      const [{ ok }] = await tx`select chat_bridge_edit_in(${account}, '901', 'Всё отлично') as ok`;
      expect(ok).toBe(true);
      await tx`reset role`;
      const [{ body_text }] = await tx`select body_text from chat_messages where id = ${r.id}`;
      expect(body_text).toBe("Всё отлично");

      // Правка и удаление на портале — в очередь тому, кому ушло.
      await tx`delete from chat_bridge_outbox`;
      await as(tx, boss);
      await tx`select chat_edit(${first.id}, ${{ type: "doc" }}::jsonb, 'Как дела?')`;
      await tx`select chat_delete_message(${first.id})`;
      const rows = await outbox(tx);
      expect(rows.map((x) => x.action)).toEqual(["edit", "delete"]);

      // Не участник чата — отказ.
      await service(tx);
      const alien = crypto.randomUUID();
      await fails(
        tx,
        () => tx`select chat_bridge_post(${account}, ${alien}, 'x', '[]'::jsonb, null, '1')`,
        "chat_forbidden",
      );
    });
  });

  test("ссылка входа одноразовая; голос кнопкой; заблокировал бота", async () => {
    await scenario(async (tx) => {
      const { boss, owner, other, chat, account } = await setup(tx);
      await as(tx, other);
      const [{ l }] = await tx`select chat_bridge_link_start('telegram') as l`;
      expect(l.username).toBe("lfp_bot");
      await fails(tx, () => tx`select chat_bridge_link_start('max')`, "chat_bridge_off");
      await service(tx);
      const [{ u }] = await tx`select chat_bridge_link_consume('telegram', ${l.token}, '222', '222', 'vera', 'Вера') as u`;
      expect(u).toBe(other);
      const [{ u: twice }] = await tx`select chat_bridge_link_consume('telegram', ${l.token}, '333', '333', '', '') as u`;
      expect(twice).toBeNull();
      await as(tx, other);
      const [{ s }] = await tx`select chat_bridge_status() as s`;
      expect(s.accounts[0].username).toBe("vera");
      expect(s.bots[0].username).toBe("lfp_bot");

      // Голос: отправка опроса этому аккаунту, кнопка второго варианта.
      await as(tx, boss);
      await tx`select chat_bridge_set(${chat}, true)`;
      await tx`select chat_poll_create(${chat}, 'Когда собрание?', '["Пн", "Вт"]'::jsonb)`;
      await tx`reset role`;
      const [{ id: ob }] = await tx`select id from chat_bridge_outbox
        where account_id = ${account} and action = 'send' order by id desc limit 1`;
      await service(tx);
      const [{ v }] = await tx`select chat_bridge_vote(${account}, ${ob}, 2) as v`;
      expect(v).toEqual({ option: "Вт", on: true });
      await tx`reset role`;
      const votes = await tx`select option_id from chat_poll_votes where user_id = ${owner}`;
      expect(votes.map((x) => x.option_id)).toEqual(["2"]);
      await service(tx);
      const [{ v: off }] = await tx`select chat_bridge_vote(${account}, ${ob}, 2) as v`;
      expect(off.on).toBe(false);

      // Заблокировал бота — отправки ему прекращаются.
      await tx`select chat_bridge_finish(${ob}, false, 'blocked', '[]'::jsonb, true)`;
      await tx`reset role`;
      const [{ status }] = await tx`select status from chat_bridge_outbox where id = ${ob}`;
      expect(status).toBe("failed");
      await tx`delete from chat_bridge_outbox`;
      await as(tx, boss);
      await tx`select chat_send(${chat}, ${{ type: "doc" }}::jsonb, 'Ещё')`;
      const rows = await outbox(tx);
      expect(rows.map((x) => x.account_id)).not.toContain(account);

      // Обзор — только администратору портала.
      await as(tx, other);
      await fails(tx, () => tx`select chat_bridge_admin_overview()`, "forbidden");
    });
  });
});
