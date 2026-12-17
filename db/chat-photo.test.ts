/**
 * Тесты картинки группы и канала (db/migrations/2026-12-17_zz_chat_photo.sql):
 * ставят и убирают владелец и админы через `chat_update`, путь — только
 * файл в папке чата, который уже лежит в бакете; сменённая картинка уходит в
 * очередь стирания, действующую держит `storage_file_referenced`.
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

describe.skipIf(!url)("картинка группы и канала (база)", () => {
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
  async function as(tx: Tx, userId: string) {
    await tx`reset role`;
    await tx`select set_config('request.jwt.claim.sub', ${userId}::text, true)`;
    await tx`set local role authenticated`;
  }
  async function file(tx: Tx, name: string) {
    await tx`reset role`;
    await tx`insert into storage.objects (bucket_id, name) values ('chat-files', ${name})`;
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

  test("владелец ставит, меняет и убирает; участник — нет; уборка", async () => {
    await scenario(async (tx) => {
      const [{ id: studio }] =
        await tx`insert into studios (name, format) values ('Тест', 'packages') returning id`;
      const owner = await staff(tx, studio, "Анна Владелец");
      const member = await staff(tx, studio, "Борис Участник");
      await as(tx, owner);
      const [{ id: chat }] =
        await tx`select chat_create_group('Отдел', ${[member]}::uuid[], null) as id`;

      const p1 = `${chat}/photo-${crypto.randomUUID()}.webp`;
      const p2 = `${chat}/photo-${crypto.randomUUID()}.webp`;
      const other = `${crypto.randomUUID()}/photo-${crypto.randomUUID()}.webp`;
      await file(tx, p1);
      await file(tx, p2);
      await file(tx, other);
      await tx`delete from storage_purge_queue`;

      // Файла нет, чужая папка, не тот вид имени — отказ.
      await as(tx, owner);
      const missing = `${chat}/photo-${crypto.randomUUID()}.webp`;
      for (const bad of [missing, other, `${chat}/x.webp`]) {
        await fails(
          tx,
          () => tx`select chat_update(${chat}, ${{ photo: bad }}::jsonb)`,
          "chat_photo_invalid",
        );
      }
      // Участник — не может.
      await as(tx, member);
      await fails(
        tx,
        () => tx`select chat_update(${chat}, ${{ photo: p1 }}::jsonb)`,
        "chat_admin_only",
      );

      await as(tx, owner);
      await tx`select chat_update(${chat}, ${{ photo: p1 }}::jsonb)`;
      await tx`reset role`;
      let [row] = await tx`select settings from chat_chats where id = ${chat}`;
      expect(row.settings.photo).toBe(p1);
      expect(row.settings.pin).toBe("admins");
      let [{ r }] = await tx`select storage_file_referenced('chat-files', ${p1}) as r`;
      expect(r).toBe(true);
      // Видно в списке чатов участнику.
      await as(tx, member);
      const [listed] = await tx`select settings from chat_list() where id = ${chat}`;
      expect(listed.settings.photo).toBe(p1);

      // Прочие настройки картинку не трогают.
      await as(tx, owner);
      await tx`select chat_update(${chat}, ${{ title: "Отдел 2", settings: { post: "admins" } }}::jsonb)`;
      await tx`reset role`;
      [row] = await tx`select settings from chat_chats where id = ${chat}`;
      expect(row.settings.photo).toBe(p1);
      expect(await tx`select 1 from storage_purge_queue`).toHaveLength(0);

      // Смена — прежняя в очередь стирания.
      await as(tx, owner);
      await tx`select chat_update(${chat}, ${{ photo: p2 }}::jsonb)`;
      await tx`reset role`;
      let queued = await tx`select name from storage_purge_queue where bucket_id = 'chat-files'`;
      expect(queued.map((q: { name: string }) => q.name)).toEqual([p1]);
      [{ r }] = await tx`select storage_file_referenced('chat-files', ${p1}) as r`;
      expect(r).toBe(false);

      // Убрать — null.
      await as(tx, owner);
      await tx`select chat_update(${chat}, ${{ photo: null }}::jsonb)`;
      await tx`reset role`;
      [row] = await tx`select settings from chat_chats where id = ${chat}`;
      expect(row.settings.photo).toBeUndefined();
      queued =
        await tx`select name from storage_purge_queue where bucket_id = 'chat-files' order by name`;
      expect(queued.map((q: { name: string }) => q.name).sort()).toEqual([p1, p2].sort());
    });
  });

  test("админ канала ставит картинку; личный чат — нельзя", async () => {
    await scenario(async (tx) => {
      const [{ id: studio }] =
        await tx`insert into studios (name, format) values ('Тест', 'packages') returning id`;
      const owner = await staff(tx, studio, "Анна Владелец");
      const admin = await staff(tx, studio, "Вера Админ");
      await as(tx, owner);
      const [{ id: chat }] =
        await tx`select chat_create_group('Канал', ${[admin]}::uuid[], null) as id`;
      await tx`select chat_member_set_role(${chat}, ${admin}, 'admin')`;
      const p = `${chat}/photo-${crypto.randomUUID()}.webp`;
      await file(tx, p);
      await as(tx, admin);
      await tx`select chat_update(${chat}, ${{ photo: p }}::jsonb)`;
      await tx`reset role`;
      const [row] = await tx`select settings from chat_chats where id = ${chat}`;
      expect(row.settings.photo).toBe(p);

      await as(tx, owner);
      const [{ id: direct }] = await tx`select chat_open_direct(${admin}) as id`;
      const d = `${direct}/photo-${crypto.randomUUID()}.webp`;
      await file(tx, d);
      await as(tx, owner);
      await fails(
        tx,
        () => tx`select chat_update(${direct}, ${{ photo: d }}::jsonb)`,
        "chat_admin_only",
      );
    });
  });
});
