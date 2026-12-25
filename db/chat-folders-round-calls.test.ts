/**
 * Папки чатов (цвет, порядок), кружочки и повтор пуша о звонке
 * (db/migrations/2026-12-24_zzzzzz_chat_folders_round_calls.sql).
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

describe.skipIf(!url)("папки, кружочки и звонок на телефоне (база)", () => {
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

  let studio: string | null = null;
  async function staff(tx: Tx, name: string): Promise<string> {
    if (!studio) {
      const [{ id }] = await tx`insert into studios (name, format) values ('Тест', 'packages') returning id`;
      studio = id;
    }
    const id = await user(tx);
    await tx`insert into user_roles (user_id, studio_id, role) values (${id}, ${studio}, 'admin'::app_role)`;
    await tx`insert into profiles (id, studio_id, full_name, email) values (${id}, ${studio}, ${name}, 'x@example.com')
             on conflict (id) do update set full_name = excluded.full_name`;
    return id;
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

  async function three(tx: Tx) {
    studio = null;
    const a = await staff(tx, "Анна");
    const b = await staff(tx, "Борис");
    const c = await staff(tx, "Вера");
    return { a, b, c };
  }

  const LINK = "https://speak.kinescope.io/abc-defg-hij";

  async function subscribe(tx: Tx, userId: string): Promise<string> {
    await asServer(tx);
    const [{ id }] = await tx`
      insert into portal_push_subscriptions (user_id, endpoint, p256dh, auth)
      values (${userId}, ${`https://fcm.googleapis.com/fcm/send/${crypto.randomUUID()}`}, 'k', 'a')
      returning id`;
    return id;
  }

  /** a звонит b; комната готова, пуш ушёл. */
  async function ring(tx: Tx, a: string, b: string) {
    await as(tx, a);
    const [{ id: chat }] = await tx`select chat_open_direct(${b}) as id`;
    const [{ r }] = await tx`select chat_call_start(${chat}) as r`;
    await asServer(tx);
    await tx`select chat_call_set_room(${r.call.id}, 'room-1', ${LINK})`;
    return { chat: chat as string, call: r.call.id as string };
  }
  const claim = (tx: Tx) => tx`select * from portal_push_claim(200)`;

  test("папки: цвет, без цвета, порядок, чужая папка", async () => {
    await scenario(async (tx) => {
      const { a, b } = await three(tx);
      await as(tx, a);
      const save = async (title: string, color: string | null) =>
        (await tx`select chat_folder_save(null, ${title}, '{}'::uuid[], null, ${color}) as id`)[0].id as string;
      const one = await save("Один", "green");
      const two = await save("Два", null);
      const three_ = await save("Три", "red");
      const list = async () =>
        (await tx`select title, color from chat_folders_list()`).map(
          (f: { title: string; color: string | null }) => [f.title, f.color],
        );
      expect(await list()).toEqual([["Один", "green"], ["Два", null], ["Три", "red"]]);

      // Прежний вызов (старая вкладка, «В папку») цвет не трогает; '' — убирает.
      await tx`select chat_folder_save(${one}, 'Один', '{}'::uuid[])`;
      expect((await list())[0]).toEqual(["Один", "green"]);
      await tx`select chat_folder_save(${one}, 'Один', '{}'::uuid[], null, '')`;
      expect((await list())[0]).toEqual(["Один", null]);
      expect(
        await failure(tx, () => tx`select chat_folder_save(${one}, 'Один', '{}'::uuid[], null, '#fff')`),
      ).toContain("chat_folder_color_invalid");

      // Иконка: null — прежняя, пусто и «folder» — обычная папка, чужой вид ключа — отказ.
      const icon = async () =>
        (await tx`select icon from chat_folders_list() where id = ${one}`)[0].icon as string | null;
      expect(await icon()).toBeNull();
      await tx`select chat_folder_save(${one}, 'Один', '{}'::uuid[], null, null, 'rocket')`;
      await tx`select chat_folder_save(${one}, 'Один', '{}'::uuid[])`;
      expect(await icon()).toBe("rocket");
      for (const none of ["", "folder"]) {
        await tx`select chat_folder_save(${one}, 'Один', '{}'::uuid[], null, null, 'rocket')`;
        await tx`select chat_folder_save(${one}, 'Один', '{}'::uuid[], null, null, ${none})`;
        expect(await icon()).toBeNull();
      }
      expect(
        await failure(tx, () => tx`select chat_folder_save(${one}, 'Один', '{}'::uuid[], null, null, '<svg>')`),
      ).toContain("chat_folder_icon_invalid");

      // Порядок: не названная в списке папка — после названных.
      await tx`select chat_folders_reorder(${[three_, one]}::uuid[])`;
      expect((await list()).map((f: string[]) => f[0])).toEqual(["Три", "Один", "Два"]);
      const four = await save("Четыре", null);
      expect((await list()).map((f: string[]) => f[0])).toEqual(["Три", "Один", "Два", "Четыре"]);
      // Чужие папки не двигаются.
      await as(tx, b);
      await tx`select chat_folders_reorder(${[four, two]}::uuid[])`;
      await as(tx, a);
      expect((await list()).map((f: string[]) => f[0])).toEqual(["Три", "Один", "Два", "Четыре"]);
    });
  });

  test("кружочек: пометка, длительность, первый кадр, превью; не видео — без пометки", async () => {
    await scenario(async (tx) => {
      const { a, b } = await three(tx);
      await as(tx, a);
      const [{ id: chat }] = await tx`select chat_open_direct(${b}) as id`;
      const send = async (file: Record<string, unknown>) =>
        (await tx`select chat_send(${chat}, null, '', null, ${[file]}::jsonb, null) as m`)[0].m.attachments[0];
      const preview = async () =>
        (await tx`select last_message from chat_list() where id = ${chat}`)[0].last_message.text;
      const round = {
        path: `${chat}/r.mp4`,
        name: "Кружочек.mp4",
        mime: "video/mp4",
        size: 5000,
        width: 384,
        height: 384,
        thumb: `${chat}/r-thumb.webp`,
        round: true,
        duration: 42.31,
      };
      expect(await send(round)).toEqual({ ...round, duration: 42.3 });
      expect(await preview()).toBe("Видеосообщение (0:42)");
      // Чужая папка у первого кадра и длительность больше предела — отброшены.
      expect(await send({ ...round, thumb: "other/x.webp", duration: 600 })).toEqual({
        path: round.path,
        name: round.name,
        mime: round.mime,
        size: 5000,
        width: 384,
        height: 384,
        round: true,
      });
      expect(await preview()).toBe("Видеосообщение");
      // Обычное видео — как раньше; картинка кружочком не станет.
      const plain = await send({ path: `${chat}/v.mp4`, name: "v.mp4", mime: "video/mp4", duration: 5 });
      expect(plain).toEqual({ path: `${chat}/v.mp4`, name: "v.mp4", mime: "video/mp4" });
      expect(await preview()).toBe("Видео");
      expect(
        (await send({ path: `${chat}/p.png`, name: "p.png", mime: "image/png", round: true })).round,
      ).toBeUndefined();
    });
  });

  test("звонок: пуш повторяется, пока звонят, и не чаще раза в 9 секунд", async () => {
    await scenario(async (tx) => {
      const { a, b } = await three(tx);
      await subscribe(tx, b);
      const { call } = await ring(tx, a, b);
      const again = async () => (await tx`select chat_call_ring_again() as n`)[0].n;
      expect(await again()).toBe(0); // только что ушёл первый
      const first = await claim(tx);
      expect(first.length).toBe(1);
      expect(first[0].title).toBe("Видеозвонок");
      await tx`update chat_calls set rang_at = now() - interval '10 seconds' where id = ${call}`;
      expect(await again()).toBe(1);
      expect(await again()).toBe(0);
      const second = await claim(tx);
      expect(second.length).toBe(1);
      expect(second[0].tag).toBe(first[0].tag);
      expect(second[0].title).toBe("Видеозвонок"); // без «(2)»
      // Ответил — больше не звонит.
      await as(tx, b);
      await tx`select chat_call_join(${call})`;
      await asServer(tx);
      await tx`update chat_calls set rang_at = now() - interval '20 seconds', ring_pushed_at = null where id = ${call}`;
      expect(await again()).toBe(0);
    });
  });

  test("звонок: не ответили — уведомление сменяется на «Пропущенный»", async () => {
    await scenario(async (tx) => {
      const { a, b } = await three(tx);
      await subscribe(tx, b);
      const { chat, call } = await ring(tx, a, b);
      const [first] = await claim(tx);
      await tx`update chat_calls set rang_at = now() - interval '46 seconds' where id = ${call}`;
      await tx`select * from chat_call_sweep()`;
      const missed = await claim(tx);
      expect(missed.length).toBe(1);
      expect(missed[0]).toMatchObject({
        title: "Пропущенный видеозвонок",
        body: "Анна",
        url: `/chats/${chat}`,
        tag: first.tag,
      });
    });
  });

  test("«Отклонить» из уведомления: только по id доставки и только пока звонят", async () => {
    await scenario(async (tx) => {
      const { a, b } = await three(tx);
      await subscribe(tx, b);
      const { call } = await ring(tx, a, b);
      const [push] = await claim(tx);
      await as(tx, b);
      expect(await failure(tx, () => tx`select chat_call_decline_push(${push.delivery_id})`)).toContain(
        "permission denied",
      );
      expect(await failure(tx, () => tx`select chat_call_ring_again()`)).toContain("permission denied");
      await asServer(tx);
      const decline = async (id: string) =>
        (await tx`select chat_call_decline_push(${id}) as ok`)[0].ok;
      expect(await decline(crypto.randomUUID())).toBe(false);
      expect(await decline(push.delivery_id)).toBe(true);
      const [row] = await tx`select end_reason from chat_calls where id = ${call}`;
      expect(row.end_reason).toBe("declined");
      expect(await decline(push.delivery_id)).toBe(false);
      // Отклонил сам — «Пропущенный» не приходит.
      expect((await claim(tx)).length).toBe(0);
    });
  });
});
