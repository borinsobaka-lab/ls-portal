/**
 * Тесты правок «Чатов» и «Компании» для ИИ-агентов
 * (db/migrations/2026-12-26_d_mcp_chats.sql): отправка агентом не гасит
 * непрочитанное (сообщение, пересылка, служебная строка, отложенное),
 * `chat_brief` — один чат участнику, `company_people_find` — поиск страницей.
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

const doc = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

describe.skipIf(!url)("чаты и компания для ИИ-агентов (база)", () => {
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

  let studio: string | null = null;
  async function staff(tx: Tx, name: string): Promise<string> {
    if (!studio) {
      const [{ id }] =
        await tx`insert into studios (name, format) values ('Тест', 'packages') returning id`;
      studio = id;
    }
    await tx`set local session_replication_role = replica`;
    const [{ id }] =
      await tx`insert into auth.users (email) values (${`u-${crypto.randomUUID()}@example.com`}) returning id`;
    await tx`set local session_replication_role = origin`;
    await tx`insert into user_roles (user_id, studio_id, role) values (${id}, ${studio}, 'admin'::app_role)`;
    await tx`insert into profiles (id, studio_id, full_name, email) values (${id}, ${studio}, ${name}, 'x@example.com')
             on conflict (id) do update set full_name = excluded.full_name`;
    return id as string;
  }

  /** Человек в портале. */
  async function as(tx: Tx, userId: string) {
    await tx`reset role`;
    await tx`select set_config('request.jwt.claim.sub', '', true)`;
    await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: userId, role: "authenticated" })}, true)`;
    await tx`set local role authenticated`;
  }
  /** ИИ-агент человека: в токене — id подключения. */
  async function asAgent(tx: Tx, userId: string) {
    await tx`reset role`;
    await tx`select set_config('request.jwt.claim.sub', '', true)`;
    await tx`select set_config('request.jwt.claims', ${JSON.stringify({
      sub: userId,
      role: "authenticated",
      mcp_connection: crypto.randomUUID(),
    })}, true)`;
    await tx`set local role authenticated`;
  }
  async function asServer(tx: Tx) {
    await tx`reset role`;
    await tx`select set_config('request.jwt.claim.sub', '', true)`;
    await tx`select set_config('request.jwt.claims', '', true)`;
  }

  async function three(tx: Tx) {
    studio = null;
    const a = await staff(tx, "Анна Агентова");
    const b = await staff(tx, "Борис Иванов");
    const c = await staff(tx, "Вера Ёлкина");
    return { a, b, c };
  }

  const send = async (tx: Tx, chat: string, text: string) => {
    const [{ m }] = await tx`select chat_send(${chat}, ${doc(text)}::jsonb, ${text}) as m`;
    return m as { id: string; seq: number };
  };
  const rowOf = async (tx: Tx, chat: string) =>
    (await tx`select * from chat_list()`).find((r: { id: string }) => r.id === chat) as {
      unread: number;
      last_seq: string;
      last_read_seq: string;
    };

  /** Группа a + b + c, где b написал три сообщения, которых a не видела. */
  async function groupWithUnread(tx: Tx, a: string, b: string, c: string) {
    await as(tx, a);
    const [{ id: chat }] =
      await tx`select chat_create_group('Команда', array[${b}, ${c}]::uuid[]) as id`;
    await as(tx, b);
    for (const text of ["раз", "два", "три"]) await send(tx, chat, text);
    await as(tx, a);
    expect((await rowOf(tx, chat)).unread).toBe(3);
    return chat as string;
  }

  test("агент отправил — три чужих остались непрочитанными; человек отправил — ноль", async () => {
    await scenario(async (tx) => {
      const { a, b, c } = await three(tx);
      const chat = await groupWithUnread(tx, a, b, c);

      await asAgent(tx, a);
      const [{ agent }] = await tx`select mcp_request() as agent`;
      expect(agent).toBe(true);
      await send(tx, chat, "ответ агента");
      await as(tx, a);
      let row = await rowOf(tx, chat);
      expect(row.unread).toBe(3);
      expect(Number(row.last_read_seq)).toBeLessThan(Number(row.last_seq));
      // Другим участникам сообщение агента — обычное новое.
      await as(tx, c);
      expect((await rowOf(tx, chat)).unread).toBeGreaterThanOrEqual(4);

      await as(tx, a);
      await send(tx, chat, "ответ человека");
      row = await rowOf(tx, chat);
      expect(row.unread).toBe(0);
      expect(Number(row.last_read_seq)).toBe(Number(row.last_seq));
    });
  });

  test("агент пишет в прочитанный чат — своё сообщение непрочитанным не остаётся", async () => {
    await scenario(async (tx) => {
      const { a, b, c } = await three(tx);
      const chat = await groupWithUnread(tx, a, b, c);
      await as(tx, a);
      await tx`select chat_mark_read(${chat})`;

      await asAgent(tx, a);
      await send(tx, chat, "первое");
      await send(tx, chat, "второе");
      await as(tx, a);
      const row = await rowOf(tx, chat);
      expect(row.unread).toBe(0);
      expect(Number(row.last_read_seq)).toBe(Number(row.last_seq));
      const [{ s }] = await tx`select chat_unread_summary() as s`;
      expect(Number((s as { chats: number }).chats)).toBe(0);
    });
  });

  test("пересылка и служебная строка от агента тоже не гасят непрочитанное", async () => {
    await scenario(async (tx) => {
      const { a, b, c } = await three(tx);
      const chat = await groupWithUnread(tx, a, b, c);
      await as(tx, a);
      const [{ id: self }] = await tx`select chat_open_self() as id`;
      const note = await send(tx, self, "заметка");

      await asAgent(tx, a);
      await tx`select chat_forward(array[${note.id}]::uuid[], array[${chat}]::uuid[], ${doc("смотрите")}::jsonb, 'смотрите')`;
      await tx`select chat_update(${chat}, '{"title":"Команда 2"}'::jsonb)`;
      await as(tx, a);
      expect((await rowOf(tx, chat)).unread).toBe(3);

      // Человек переименовал — как раньше, чат прочитан до служебной строки.
      await tx`select chat_update(${chat}, '{"title":"Команда 3"}'::jsonb)`;
      expect((await rowOf(tx, chat)).unread).toBe(0);
    });
  });

  test("отложенное от агента при отправке не гасит непрочитанное, от человека — гасит", async () => {
    await scenario(async (tx) => {
      const { a, b, c } = await three(tx);
      const chat = await groupWithUnread(tx, a, b, c);
      const soon = new Date(Date.now() + 3600_000).toISOString();

      await asAgent(tx, a);
      const [{ s }] =
        await tx`select chat_schedule(${chat}, ${doc("позже")}::jsonb, 'позже', ${soon}::timestamptz) as s`;
      const id = (s as { id: string }).id;
      await asServer(tx);
      const [{ via }] = await tx`select via_agent as via from chat_scheduled where id = ${id}`;
      expect(via).toBe(true);
      await tx`update chat_scheduled set send_at = now() - interval '1 minute' where id = ${id}`;
      const [{ n }] = await tx`select chat_scheduled_tick() as n`;
      expect(n).toBe(1);
      await as(tx, a);
      expect((await rowOf(tx, chat)).unread).toBe(3);

      const [{ s: s2 }] =
        await tx`select chat_schedule(${chat}, ${doc("сам")}::jsonb, 'сам', ${soon}::timestamptz) as s`;
      const id2 = (s2 as { id: string }).id;
      await asServer(tx);
      const [{ via: via2 }] =
        await tx`select via_agent as via from chat_scheduled where id = ${id2}`;
      expect(via2).toBe(false);
      await tx`update chat_scheduled set send_at = now() - interval '1 minute' where id = ${id2}`;
      await tx`select chat_scheduled_tick()`;
      await as(tx, a);
      expect((await rowOf(tx, chat)).unread).toBe(0);
    });
  });

  test("chat_brief: участнику — чат без счётчиков, постороннему — отказ", async () => {
    await scenario(async (tx) => {
      const { a, b, c } = await three(tx);
      await as(tx, a);
      const [{ id: group }] =
        await tx`select chat_create_group('Команда', array[${b}]::uuid[]) as id`;
      const [{ id: direct }] = await tx`select chat_open_direct(${b}) as id`;
      await send(tx, group, "привет");

      await as(tx, b);
      const [{ g }] = await tx`select chat_brief(${group}) as g`;
      const brief = g as Record<string, unknown>;
      expect(brief.id).toBe(group);
      expect(brief.kind).toBe("group");
      expect(brief.title).toBe("Команда");
      expect(brief.my_role).toBe("member");
      expect(brief.member_count).toBe(2);
      expect(Number(brief.last_seq)).toBeGreaterThan(Number(brief.last_read_seq));
      expect(brief.notify).toBe("all");
      const [{ d }] = await tx`select chat_brief(${direct}) as d`;
      expect((d as { peer_id: string }).peer_id).toBe(a);
      // Чтение чат прочитанным не отмечает.
      const [{ g: again }] = await tx`select chat_brief(${group}) as g`;
      expect((again as { last_read_seq: number }).last_read_seq).toBe(brief.last_read_seq);

      await as(tx, c);
      expect(await failure(tx, () => tx`select chat_brief(${group})`)).toContain("chat_forbidden");
      expect(await failure(tx, () => tx`select chat_brief(${direct})`)).toContain("chat_forbidden");
    });
  });

  test("chat_brief: у темы — название группы", async () => {
    await scenario(async (tx) => {
      const { a, b } = await three(tx);
      await as(tx, a);
      const [{ id: group }] =
        await tx`select chat_create_group('Команда', array[${b}]::uuid[]) as id`;
      await tx`select chat_topics_enable(${group}, true, null)`;
      const [{ id: topic }] = await tx`select chat_topic_create(${group}, 'Отчёты') as id`;
      await as(tx, b);
      const [{ t }] = await tx`select chat_brief(${topic}) as t`;
      const brief = t as Record<string, unknown>;
      expect(brief.kind).toBe("topic");
      expect(brief.parent_id).toBe(group);
      expect(brief.parent_title).toBe("Команда");
      expect(brief.title).toBe("Отчёты");
    });
  });

  test("company_people_find: слова запроса, страницы, те же строки, что company_people", async () => {
    await scenario(async (tx) => {
      const { a, b, c } = await three(tx);
      await as(tx, a);
      const all = await tx`select * from company_people()`;
      const [{ r: everyone }] = await tx`select company_people_find(null, 100, 0) as r`;
      const total = Number((everyone as { total: number }).total);
      expect(total).toBe(all.length);

      const [{ r }] = await tx`select company_people_find('иванов борис', 20, 0) as r`;
      const found = r as { total: number; people: { user_id: string; can_message: boolean }[] };
      expect(found.people.map((p) => p.user_id)).toEqual([b]);
      expect(Number(found.total)).toBe(1);
      const same = all.find((p: { user_id: string }) => p.user_id === b);
      expect(found.people[0].can_message).toBe(same.can_message);

      // «е» находит «ё».
      const [{ r: yo }] = await tx`select company_people_find('елкина', 20, 0) as r`;
      expect((yo as { people: { user_id: string }[] }).people.map((p) => p.user_id)).toEqual([c]);

      const [{ r: p1 }] = await tx`select company_people_find(null, 1, 0) as r`;
      const [{ r: p2 }] = await tx`select company_people_find(null, 1, 1) as r`;
      const first = (p1 as { people: { user_id: string }[] }).people;
      const second = (p2 as { people: { user_id: string }[] }).people;
      expect(first.length).toBe(1);
      expect(second.length).toBe(1);
      expect(second[0].user_id).not.toBe(first[0].user_id);

      const [{ r: none }] = await tx`select company_people_find('нетакогочеловека', 20, 0) as r`;
      expect(Number((none as { total: number }).total)).toBe(0);
    });
  });

  test("company_people_find: не человеку портала — отказ", async () => {
    await scenario(async (tx) => {
      await three(tx);
      await tx`set local session_replication_role = replica`;
      const [{ id: stranger }] =
        await tx`insert into auth.users (email) values (${`s-${crypto.randomUUID()}@example.com`}) returning id`;
      await tx`set local session_replication_role = origin`;
      await as(tx, stranger as string);
      expect(await failure(tx, () => tx`select company_people_find(null, 20, 0)`)).toContain(
        "forbidden",
      );
    });
  });
});
