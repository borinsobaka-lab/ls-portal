/**
 * Тесты чат-ботов (db/migrations/2026-12-25_chat_bots.sql): ботов ведёт право
 * «Управляет чат-ботами», в группе и канале бота выбирают владелец и админы;
 * сообщение уходит в очередь участникам, вошедшим в бота этого чата (кроме
 * автора и «Уведомлений: нет»), и в личный бот не дублируется; убрали из чата
 * — не приходит; из бота — сообщение от имени человека с отметкой `via`, в
 * канал — нельзя никому; правка и удаление; голос кнопкой; темы; «кто вошёл».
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

describe.skipIf(!url)("чат-боты Telegram и MAX (база)", () => {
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
  async function bot(tx: Tx, title: string, messenger = "telegram", notifications = false) {
    await tx`reset role`;
    const [{ id }] = await tx`
      insert into messenger_bots (messenger, title, enabled, for_notifications, token_cipher, bot_username, external_id)
      values (${messenger}, ${title}, true, ${notifications}, 'x', ${`${title}_bot`}, ${crypto.randomUUID()}) returning id`;
    return id as string;
  }
  async function link(tx: Tx, botId: string, user: string, ext: string) {
    await service(tx);
    const [{ id }] =
      await tx`select messenger_link_account(${botId}::uuid, ${user}::uuid, ${ext}, ${ext}, 'nick', 'Имя', 'email') as id`;
    return id as string;
  }
  async function send(tx: Tx, user: string, chat: string, text: string) {
    await as(tx, user);
    const [{ m }] = await tx`select chat_send(${chat}, ${{ type: "doc" }}::jsonb, ${text}) as m`;
    return m as { id: string; seq: number; via: string | null };
  }
  async function outbox(tx: Tx) {
    await tx`reset role`;
    return tx`select id, account_id, message_id, action, payload, silent, status from chat_bot_outbox order by id`;
  }
  async function clear(tx: Tx) {
    await tx`reset role`;
    await tx`delete from chat_bot_outbox`;
  }
  async function claim(tx: Tx) {
    await service(tx);
    return (await tx`select * from chat_bot_claim(50) as j`).map((r) => r.j);
  }
  async function setup(tx: Tx) {
    const [{ id: studio }] =
      await tx`insert into studios (name, format) values ('Тест', 'packages') returning id`;
    const boss = await staff(tx, studio, "Анна УК");
    const owner = await staff(tx, studio, "Борис Собственник");
    const other = await staff(tx, studio, "Вера Без бота");
    const tg = await bot(tx, "club");
    await as(tx, boss);
    const [{ id: chat }] =
      await tx`select chat_create_group('Клуб Сокол', ${[owner, other]}::uuid[], null) as id`;
    const account = await link(tx, tg, owner, "111");
    return { studio, boss, owner, other, tg, chat: chat as string, account };
  }

  test("бота выбирают владелец и админы; сообщение — вошедшим участникам, без копии в личный бот", async () => {
    await scenario(async (tx) => {
      const { boss, owner, other, tg, chat, account } = await setup(tx);
      const personal = await bot(tx, "personal", "telegram", true);
      await link(tx, personal, owner, "111");
      await link(tx, personal, other, "222");

      await send(tx, boss, chat, "до включения");
      expect(await outbox(tx)).toHaveLength(0);

      await as(tx, other);
      await fails(tx, () => tx`select chat_bot_set(${chat}, 'telegram', ${tg})`, "chat_admin_only");
      const [{ g: plain }] = await tx`select chat_bots_get(${chat}) as g`;
      expect(plain.options).toBeNull();
      await as(tx, boss);
      await fails(tx, () => tx`select chat_bot_set(${chat}, 'max', ${tg})`, "messenger_off");
      const [{ g }] = await tx`select chat_bots_get(${chat}) as g`;
      expect(g.options.map((o: { title: string }) => o.title).sort()).toEqual(["club", "personal"]);
      await tx`select chat_bot_set(${chat}, 'telegram', ${tg})`;
      let rows = await outbox(tx);
      expect(rows.map((r) => r.action)).toEqual(["notice"]);
      expect(rows[0].payload.text).toContain("Клуб Сокол");
      await clear(tx);
      await tx`delete from messenger_deliveries`;

      const m = await send(tx, boss, chat, "Привет");
      expect(m.via).toBeNull();
      rows = await outbox(tx);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ account_id: account, message_id: m.id, action: "send", silent: false });
      // Личный бот: Борису — нет (получит чат-бот), Вере — да.
      const personalRows = await tx`select user_id from messenger_deliveries where kind like 'chat%'`;
      expect(personalRows.map((r) => r.user_id)).toEqual([other]);

      // Чат смотрят на портале — в бота всё равно приходит; тишина — без звука.
      await clear(tx);
      await tx`insert into portal_presence (user_id, last_active_at) values (${owner}, now())`;
      await as(tx, owner);
      await tx`select chat_set_notify(${chat}, 'mentions')`;
      await send(tx, boss, chat, "Без звука");
      rows = await outbox(tx);
      expect(rows.map((r) => r.silent)).toEqual([true]);

      // «Уведомления: нет» и автор — не уходит.
      await clear(tx);
      await as(tx, owner);
      await tx`select chat_set_notify(${chat}, 'none')`;
      await send(tx, boss, chat, "Тишина");
      await as(tx, owner);
      await tx`select chat_set_notify(${chat}, 'all')`;
      await send(tx, owner, chat, "Сам");
      expect(await outbox(tx)).toHaveLength(0);

      // Бот выключен или отключён от чата — не уходит.
      await tx`update messenger_bots set enabled = false where id = ${tg}`;
      await send(tx, boss, chat, "Бот выключен");
      expect(await outbox(tx)).toHaveLength(0);
      await tx`update messenger_bots set enabled = true where id = ${tg}`;
      await as(tx, boss);
      await tx`select chat_bot_set(${chat}, 'telegram', null)`;
      await send(tx, boss, chat, "Без бота");
      expect(await outbox(tx)).toHaveLength(0);
      const system = await tx`select content->'system'->>'type' as t from chat_messages
                               where chat_id = ${chat} and kind = 'system' order by seq desc limit 1`;
      expect(system[0].t).toBe("bot_off");
    });
  });

  test("убрали из чата или закрыли доступ — ждущее не уходит, из бота не пишется", async () => {
    await scenario(async (tx) => {
      const { boss, owner, chat, tg, account } = await setup(tx);
      await as(tx, boss);
      await tx`select chat_bot_set(${chat}, 'telegram', ${tg})`;
      await clear(tx);
      await send(tx, boss, chat, "Секрет");
      await as(tx, boss);
      await tx`select chat_member_remove(${chat}, ${owner})`;
      expect(await claim(tx)).toEqual([]);
      const rows = await outbox(tx);
      expect(rows[0].status).toBe("done");
      await service(tx);
      await fails(
        tx,
        () => tx`select chat_bot_post(${account}, ${chat}, 'x', '[]'::jsonb, null, '1')`,
        "chat_forbidden",
      );
      expect(await tx`select * from chat_bot_chats(${account})`).toHaveLength(0);

      // Вернули — бот предупредил; закрыли доступ к порталу — тишина.
      await as(tx, boss);
      await tx`select chat_members_add(${chat}, ${[owner]}::uuid[])`;
      expect((await outbox(tx)).at(-1).payload.text).toContain("Вас добавили в чат");
      await clear(tx);
      await tx`delete from user_roles where user_id = ${owner}`;
      await send(tx, boss, chat, "Ещё секрет");
      expect(await outbox(tx)).toHaveLength(0);
      await service(tx);
      await fails(
        tx,
        () => tx`select chat_bot_post(${account}, ${chat}, 'x', '[]'::jsonb, null, '1')`,
        "messenger_no_access",
      );
    });
  });

  test("из бота в группу: via, повтор, ответ, правка и удаление в обе стороны", async () => {
    await scenario(async (tx) => {
      const { boss, chat, tg, account } = await setup(tx);
      await as(tx, boss);
      await tx`select chat_bot_set(${chat}, 'telegram', ${tg})`;
      await clear(tx);
      const first = await send(tx, boss, chat, "Как дела в клубе?");
      const [out] = await claim(tx);
      expect(out.message).toMatchObject({ author: "Анна УК", chat_title: "Клуб Сокол", show_chat: false, channel: false });
      expect(out.account.bot_id).toBe(tg);
      await tx`select chat_bot_finish(${out.id}, true, null, ${[{ ext_id: "900", part: 0, kind: "text" }]}::jsonb)`;

      const [{ c }] = await tx`select chat_bot_reply_chat(${account}, '900') as c`;
      expect(c).toBe(chat);
      const [{ r }] = await tx`select chat_bot_post(${account}, ${chat}, ${"Всё хорошо\nспасибо"},
        '[]'::jsonb, '900', '901', ${["902"]}::text[]) as r`;
      expect(r.via).toBe("telegram");
      expect(r.reply.seq).toBe(first.seq);
      expect(r.content.content).toHaveLength(2);
      const [{ r: again }] =
        await tx`select chat_bot_post(${account}, ${chat}, 'Всё хорошо', '[]'::jsonb, null, '901') as r`;
      expect(again.id).toBe(r.id);
      expect((await tx`select chat_bot_reply_chat(${account}, '902') as c`)[0].c).toBe(chat);
      expect((await send(tx, boss, chat, "Ок")).via).toBeNull();

      await service(tx);
      expect((await tx`select chat_bot_change(${account}, '902', 'другое') as ok`)[0].ok).toBe(false);
      expect((await tx`select chat_bot_change(${account}, '901', 'Всё отлично') as ok`)[0].ok).toBe(true);
      await tx`reset role`;
      expect((await tx`select body_text from chat_messages where id = ${r.id}`)[0].body_text).toBe("Всё отлично");
      await service(tx);
      expect((await tx`select chat_bot_change(${account}, '901', null) as ok`)[0].ok).toBe(true);
      await tx`reset role`;
      expect((await tx`select deleted_at from chat_messages where id = ${r.id}`)[0].deleted_at).not.toBeNull();

      await clear(tx);
      await as(tx, boss);
      await tx`select chat_edit(${first.id}, ${{ type: "doc" }}::jsonb, 'Как дела?')`;
      await tx`select chat_delete_message(${first.id})`;
      expect((await outbox(tx)).map((x) => x.action)).toEqual(["edit", "delete"]);
    });
  });

  test("канал — только чтение, даже владельцу; несколько чатов — с названием; темы", async () => {
    await scenario(async (tx) => {
      const { boss, owner, chat, tg, account } = await setup(tx);
      await as(tx, boss);
      await tx`select chat_bot_set(${chat}, 'telegram', ${tg})`;
      await tx`reset role`;
      const [{ id: channel }] = await tx`
        insert into chat_chats (kind, title, created_by, settings)
        values ('group', 'Новости сети', ${owner}, '{"channel": true}'::jsonb) returning id`;
      await tx`insert into chat_members (chat_id, user_id, role) values
        (${channel}, ${owner}, 'owner'), (${channel}, ${boss}, 'admin')`;
      await as(tx, boss);
      await tx`select chat_bot_set(${channel}, 'telegram', ${tg})`;
      expect((await outbox(tx)).at(-1).payload.text).toContain("только для чтения");
      await clear(tx);
      await send(tx, boss, channel, "Объявление");
      const [out] = await claim(tx);
      expect(out.message).toMatchObject({ channel: true, show_chat: true, chat_title: "Новости сети" });
      await fails(
        tx,
        () => tx`select chat_bot_post(${account}, ${channel}, 'x', '[]'::jsonb, null, '1')`,
        "chat_bot_channel_read_only",
      );
      let chats = await tx`select * from chat_bot_chats(${account})`;
      expect(Object.fromEntries(chats.map((c) => [c.title, c.writable]))).toEqual({
        "Новости сети": false,
        "Клуб Сокол": true,
      });

      // Темы группы — отдельными чатами, бот — один на группу.
      await as(tx, boss);
      await tx`select chat_topics_enable(${chat}, true)`;
      const [{ t }] = await tx`select chat_topic_create(${chat}, 'Ремонт') as t`;
      const topic = (typeof t === "string" ? t : t.id) as string;
      await clear(tx);
      await send(tx, boss, topic, "Краска");
      const [inTopic] = await claim(tx);
      expect(inTopic.message.chat_title).toBe("Клуб Сокол › Ремонт");
      const [{ r }] = await tx`select chat_bot_post(${account}, ${topic}, 'Белая', '[]'::jsonb, null, '7') as r`;
      expect(r.chat_id).toBe(topic);
      chats = await tx`select title from chat_bot_chats(${account})`;
      expect(chats.map((c) => c.title).sort()).toEqual(["Клуб Сокол › Общая", "Клуб Сокол › Ремонт", "Новости сети"]);
    });
  });

  test("кто вошёл; отключить может админ чата и кто ведёт ботов; голос; остановил бота", async () => {
    await scenario(async (tx) => {
      const { studio, boss, owner, other, chat, tg, account } = await setup(tx);
      await as(tx, boss);
      await tx`select chat_bot_set(${chat}, 'telegram', ${tg})`;
      await fails(tx, () => tx`select messenger_bots_overview()`, "forbidden");
      await fails(tx, () => tx`select messenger_bot_details(${tg})`, "forbidden");
      await fails(tx, () => tx`select * from chat_bots`, "permission denied");

      let rows = await tx`select * from chat_bot_members(${chat})`;
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ user_id: owner, messenger: "telegram", state: "on", account_id: account });
      await as(tx, other);
      rows = await tx`select * from chat_bot_members(${chat})`;
      expect(rows[0].account_id).toBeNull();
      await fails(tx, () => tx`select chat_bot_unlink(${chat}, ${account})`, "chat_admin_only");
      const [{ s }] = await tx`select messenger_status() as s`;
      expect(s.bots).toEqual([]);
      expect(s.chat_bots[0]).toMatchObject({ bot_id: tg, state: "none", chats: ["Клуб Сокол"] });
      const [{ l }] = await tx`select messenger_link_start(${tg}) as l`;
      expect(l.username).toBe("club_bot");
      const alien = await staff(tx, studio, "Глеб Чужой");
      await as(tx, alien);
      await fails(tx, () => tx`select messenger_link_start(${tg})`, "messenger_off");
      await fails(tx, () => tx`select chat_bots_get(${chat})`, "chat_forbidden");

      // Право «Управляет чат-ботами».
      await tx`reset role`;
      await tx`insert into access_user_rights (user_id, portal, rights) values (${boss}, true, '{chats.bots}')
               on conflict (user_id) do update set portal = true, rights = '{chats.bots}'`;
      await as(tx, boss);
      const [{ o }] = await tx`select messenger_bots_overview() as o`;
      const mine = o.bots.find((b: { id: string }) => b.id === tg);
      expect(mine).toMatchObject({ chats: 1, accounts: 1, has_token: true });
      expect(JSON.stringify(o)).not.toContain("token_cipher");
      const [{ d }] = await tx`select messenger_bot_details(${tg}) as d`;
      expect(d.chats[0]).toMatchObject({ title: "Клуб Сокол", members: 3, linked: 1 });
      expect(d.people.filter((p: { state: string }) => p.state === "none")).toHaveLength(2);

      // Опрос: голос кнопкой бота.
      await clear(tx);
      await as(tx, boss);
      await tx`select chat_poll_create(${chat}, 'Когда встреча?', ${["Пн", "Вт"]}::jsonb, false, false)`;
      const [poll] = await claim(tx);
      expect(poll.message.poll.options.map((x: { text: string }) => x.text)).toEqual(["Пн", "Вт"]);
      const [{ v }] = await tx`select chat_bot_vote(${account}, ${poll.id}, 2) as v`;
      expect(v).toMatchObject({ option: "Вт", on: true });
      expect(v.options[1]).toMatchObject({ count: 1, mine: true });

      // Остановил бота — больше не шлём, админ это видит.
      await tx`select chat_bot_finish(${poll.id}, false, 'blocked', '[]'::jsonb, true)`;
      await clear(tx);
      await send(tx, boss, chat, "Ау");
      expect(await outbox(tx)).toHaveLength(0);
      await as(tx, boss);
      expect((await tx`select state from chat_bot_members(${chat})`)[0].state).toBe("blocked");
      await tx`select chat_bot_unlink(${chat}, ${account})`;
      expect(await tx`select * from chat_bot_members(${chat})`).toHaveLength(0);
    });
  });
});
