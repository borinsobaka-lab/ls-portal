/**
 * Тесты уборки удалённого в «Клубе» и приложении и следов удалённых
 * сообщений (db/migrations/2026-12-24_zzzzz_deletion_cleanup_club.sql):
 * картинки новостей, услуг, абонементов, тренеров, тренировок, «О нас»,
 * иконка приложения, аватарка клиента, фото диагностики — в очередь при
 * удалении и замене и стираются, только если на них больше ничто не
 * ссылается; скрытое (архив) файлы сохраняет; суточная страховка; удалённое
 * сообщение уносит опрос и текст из уведомлений, удалённый комментарий
 * задачи — текст из уведомлений.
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

describe.skipIf(!url)("уборка удалённого: клуб, приложение, уведомления (база)", () => {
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
        await tx`delete from storage_purge_queue`;
        await fn(tx as unknown as Tx);
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    }
  }

  async function studioOf(tx: Tx): Promise<string> {
    const [{ id }] =
      await tx`insert into studios (name, format) values ('Тест', 'packages') returning id`;
    return id as string;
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
  async function asServer(tx: Tx) {
    await tx`reset role`;
    await tx`select set_config('request.jwt.claim.sub', '', true)`;
  }

  async function object(tx: Tx, bucket: string, name: string, daysAgo = 1) {
    await tx`insert into storage.objects (bucket_id, name, created_at)
             values (${bucket}, ${name}, now() - make_interval(days => ${daysAgo}))`;
  }

  /** Что сервер стёр бы сейчас (стёртое уходит из бакета, как у Storage). */
  async function purge(tx: Tx): Promise<string[]> {
    const rows = (await tx`select bucket_id, name from storage_purge_due(1000)`) as {
      bucket_id: string;
      name: string;
    }[];
    for (const r of rows) {
      await tx`delete from storage.objects where bucket_id = ${r.bucket_id} and name = ${r.name}`;
    }
    return rows.map((r) => `${r.bucket_id}:${r.name}`).sort();
  }

  const file = (folder: string, ext = "webp") => `${folder}/${crypto.randomUUID()}.${ext}`;

  test("новость: замена картинки стирает прежнюю, удаление — обе; полный адрес — тот же файл", async () => {
    await scenario(async (tx) => {
      const image = file("app/image");
      const image2 = file("app/image");
      const banner = file("app/banner");
      for (const f of [image, image2, banner]) await object(tx, "news-media", f);
      const [{ id }] = await tx`
        insert into news (title, image_url, banner_url)
        values ('Акция', ${image}, ${`https://db.example.com/storage/v1/object/public/news-media/${banner}`})
        returning id`;
      // Правка текста файлы не трогает.
      await tx`update news set title = 'Акция!' where id = ${id}`;
      expect(await purge(tx)).toEqual([]);
      await tx`update news set image_url = ${image2} where id = ${id}`;
      expect(await purge(tx)).toEqual([`news-media:${image}`]);
      await tx`delete from news where id = ${id}`;
      expect(await purge(tx)).toEqual([`news-media:${banner}`, `news-media:${image2}`].sort());
    });
  });

  test("услуга, абонемент, тренер, тренировка: файл уходит с удалённой строкой; общий — пока есть ссылка", async () => {
    await scenario(async (tx) => {
      const studio = await studioOf(tx);
      const svc = file("app/image");
      const cover = file("covers");
      const photo = file("trainers");
      const shared = file("workouts");
      await object(tx, "services-media", svc);
      await object(tx, "memberships-media", cover);
      await object(tx, "trainer-photos", photo);
      await object(tx, "workout-photos", shared);
      const [{ id: s }] =
        await tx`insert into services (title, image_url) values ('Массаж', ${svc}) returning id`;
      const [{ id: m }] =
        await tx`insert into memberships (studio_id, name, cover_url) values (${studio}, 'Пакет', ${cover}) returning id`;
      const [{ id: t }] =
        await tx`insert into trainers (full_name, photo_url) values ('Тренер', ${photo}) returning id`;
      const [{ id: w1 }] =
        await tx`insert into workouts (studio_id, name, photo_url) values (${studio}, 'Растяжка', ${shared}) returning id`;
      const [{ id: w2 }] =
        await tx`insert into workouts (studio_id, name, photo_url) values (${studio}, 'Растяжка 2', ${shared}) returning id`;

      await tx`delete from services where id = ${s}`;
      await tx`delete from memberships where id = ${m}`;
      await tx`delete from trainers where id = ${t}`;
      await tx`delete from workouts where id = ${w1}`;
      // Фото тренировки стоит и у второй строки каталога — остаётся.
      expect(await purge(tx)).toEqual(
        [`services-media:${svc}`, `memberships-media:${cover}`, `trainer-photos:${photo}`].sort(),
      );
      await tx`delete from workouts where id = ${w2}`;
      expect(await purge(tx)).toEqual([`workout-photos:${shared}`]);
    });
  });

  test("архив не чистит: скрытый абонемент и тренер без клубов сохраняют картинки", async () => {
    await scenario(async (tx) => {
      const studio = await studioOf(tx);
      const cover = file("covers");
      const photo = file("trainers");
      await object(tx, "memberships-media", cover, 30);
      await object(tx, "trainer-photos", photo, 30);
      const [{ id: m }] =
        await tx`insert into memberships (studio_id, name, cover_url) values (${studio}, 'Пакет', ${cover}) returning id`;
      const [{ id: t }] =
        await tx`insert into trainers (full_name, photo_url) values ('Тренер', ${photo}) returning id`;
      await tx`update memberships set is_active = false where id = ${m}`;
      await tx`update trainers set full_name = 'Тренер (уволен)' where id = ${t}`;
      expect(await purge(tx)).toEqual([]);
      const rows = (await tx`select bucket_id || ':' || name as f from storage_gc_candidates(5000)`) as {
        f: string;
      }[];
      const names = rows.map((r) => r.f);
      expect(names).not.toContain(`memberships-media:${cover}`);
      expect(names).not.toContain(`trainer-photos:${photo}`);
    });
  });

  test("«О нас»: убранное из галереи и ленты фото стирается, оставшиеся — нет", async () => {
    await scenario(async (tx) => {
      const cover = file("about");
      const g1 = file("about");
      const g2 = file("about");
      const post = file("about");
      for (const f of [cover, g1, g2, post]) await object(tx, "studio-photos", f);
      await tx`delete from app_about_settings where format = 'packages'`;
      await purge(tx);
      await tx`
        insert into app_about_settings (format, cover_photo_path, first_studio_photos, instagram_posts)
        values ('packages', ${cover}, ${[g1, g2]}::text[],
                ${[{ path: post, url: "https://instagram.com/p/1" }]}::jsonb)`;
      await tx`update app_about_settings set first_studio_photos = ${[g2]}::text[],
                                             instagram_posts = '[]'::jsonb
                where format = 'packages'`;
      expect(await purge(tx)).toEqual([`studio-photos:${g1}`, `studio-photos:${post}`].sort());
      await tx`update app_about_settings set cover_photo_path = null where format = 'packages'`;
      expect(await purge(tx)).toEqual([`studio-photos:${cover}`]);
    });
  });

  test("иконка приложения: новая загрузка стирает прежнюю папку", async () => {
    await scenario(async (tx) => {
      const oldDir = crypto.randomUUID();
      const newDir = crypto.randomUUID();
      for (const d of [oldDir, newDir]) {
        await object(tx, "app-icons", `${d}/icon-192.png`);
        await object(tx, "app-icons", `${d}/icon-512.png`);
      }
      await tx`insert into app_install_settings (format, app_icon_path) values ('packages', ${oldDir})
               on conflict (format) do update set app_icon_path = excluded.app_icon_path`;
      await purge(tx);
      await tx`update app_install_settings set app_icon_path = ${newDir} where format = 'packages'`;
      expect(await purge(tx)).toEqual(
        [`app-icons:${oldDir}/icon-192.png`, `app-icons:${oldDir}/icon-512.png`].sort(),
      );
    });
  });

  test("клиент: новая аватарка стирает прежнюю, удалённая карточка — аватарку и фото диагностик", async () => {
    await scenario(async (tx) => {
      const studio = await studioOf(tx);
      const uid = crypto.randomUUID();
      const a1 = `${uid}/avatar-1.webp`;
      const a2 = `${uid}/avatar-2.webp`;
      const base = "https://db.example.com/storage/v1/object/public/avatars/";
      await object(tx, "avatars", a1);
      await object(tx, "avatars", a2);
      const [{ id: client }] = await tx`
        insert into clients (studio_id, full_name, photo_url) values (${studio}, 'Клиент', ${base + a1})
        returning id`;
      const d1 = `${client}/${crypto.randomUUID()}.jpg`;
      const d2 = `${client}/${crypto.randomUUID()}.jpg`;
      await object(tx, "body-diagnostics", d1);
      await object(tx, "body-diagnostics", d2);
      const [{ id: diag }] = await tx`
        insert into body_diagnostics (client_id, diagnostic_date, photo_paths)
        values (${client}, current_date, ${[d1, d2]}::text[]) returning id`;

      await tx`update clients set photo_url = ${base + a2} where id = ${client}`;
      expect(await purge(tx)).toEqual([`avatars:${a1}`]);
      // Фото убрали из диагностики.
      await tx`update body_diagnostics set photo_paths = ${[d2]}::text[] where id = ${diag}`;
      expect(await purge(tx)).toEqual([`body-diagnostics:${d1}`]);
      await tx`delete from clients where id = ${client}`;
      expect(await purge(tx)).toEqual([`avatars:${a2}`, `body-diagnostics:${d2}`].sort());
    });
  });

  test("суточная страховка: осиротевшие файлы клуба старше недели; свежие и со ссылками — нет", async () => {
    await scenario(async (tx) => {
      const studio = await studioOf(tx);
      const used = file("app/image");
      const orphan = file("app/image");
      const fresh = file("app/image");
      const uid = crypto.randomUUID();
      const avatar = `${uid}/avatar-1.webp`;
      const avatarOrphan = `${uid}/avatar-0.webp`;
      await object(tx, "news-media", used, 30);
      await object(tx, "news-media", orphan, 30);
      await object(tx, "news-media", fresh, 3);
      await object(tx, "avatars", avatar, 30);
      await object(tx, "avatars", avatarOrphan, 30);
      await object(tx, "kb-media", `academy/${crypto.randomUUID()}/x.png`, 30);
      await tx`insert into news (title, image_url) values ('Акция', ${used})`;
      await tx`insert into clients (studio_id, full_name, photo_url)
               values (${studio}, 'Клиент', ${"https://db.example.com/storage/v1/object/public/avatars/" + avatar})`;
      const rows = (await tx`select bucket_id || ':' || name as f from storage_gc_candidates(5000)`) as {
        f: string;
      }[];
      const names = rows.map((r) => r.f);
      expect(names).toContain(`news-media:${orphan}`);
      expect(names).toContain(`avatars:${avatarOrphan}`);
      expect(names).not.toContain(`news-media:${used}`);
      expect(names).not.toContain(`news-media:${fresh}`);
      expect(names).not.toContain(`avatars:${avatar}`);
      expect(names.some((n) => n.startsWith("kb-media:"))).toBe(false);
    });
  });

  test("удалённое сообщение: опрос с голосами и текст в уведомлениях уходят", async () => {
    await scenario(async (tx) => {
      const studio = await studioOf(tx);
      const a = await staff(tx, studio, "Анна");
      const b = await staff(tx, studio, "Борис");
      await as(tx, a);
      const [{ id: chat }] = await tx`select chat_open_direct(${b}) as id`;
      const [{ m: first }] =
        await tx`select chat_send(${chat}, ${doc("Секрет")}::jsonb, 'Секрет', null, '[]'::jsonb, null) as m`;
      const msg = first as { id: string; seq: number };
      const link = `/chats/${chat}?m=${msg.seq}`;
      await asServer(tx);
      const before = await tx`select body from notif_items where user_id = ${b} and url = ${link}`;
      expect(before).toHaveLength(1);
      // Копии, которые ещё не ушли: письмо и сообщение в мессенджер.
      await tx`insert into portal_email_deliveries (user_id, email, kind, title, body, url)
               values (${b}, 'b@example.com', 'chat.direct', 'Анна', 'Секрет', ${link})`;
      await as(tx, a);
      await tx`select chat_delete_message(${msg.id})`;
      await asServer(tx);
      expect(await tx`select 1 from notif_items where user_id = ${b} and url = ${link}`).toHaveLength(0);
      expect(await tx`select 1 from portal_email_deliveries where user_id = ${b} and url = ${link}`).toHaveLength(0);

      // Прочитанное уведомление остаётся строкой без текста.
      await as(tx, a);
      const [{ m: second }] =
        await tx`select chat_send(${chat}, ${doc("Пароль 123")}::jsonb, 'Пароль 123', null, '[]'::jsonb, null) as m`;
      const msg2 = second as { id: string; seq: number };
      const link2 = `/chats/${chat}?m=${msg2.seq}`;
      await asServer(tx);
      await tx`update notif_items set read_at = now() where user_id = ${b} and url = ${link2}`;
      await as(tx, a);
      await tx`select chat_delete_message(${msg2.id})`;
      await asServer(tx);
      const left = await tx`select body from notif_items where user_id = ${b} and url = ${link2}`;
      expect(left.map((r: { body: string }) => r.body)).toEqual(["Сообщение удалено"]);

      // Опрос.
      await as(tx, a);
      const [{ id: group }] = await tx`select chat_create_group('Отдел', ${[b]}::uuid[]) as id`;
      const [{ m: p }] =
        await tx`select chat_poll_create(${group}, 'Когда планёрка?', '["Пн", "Вт"]'::jsonb) as m`;
      const poll = p as { id: string; poll: { options: { id: string }[] } };
      await as(tx, b);
      await tx`select chat_poll_vote(${poll.id}, ${[poll.poll.options[0].id]}::text[])`;
      await as(tx, a);
      await tx`select chat_delete_message(${poll.id})`;
      await asServer(tx);
      expect(await tx`select 1 from chat_polls where message_id = ${poll.id}`).toHaveLength(0);
      expect(await tx`select 1 from chat_poll_votes where message_id = ${poll.id}`).toHaveLength(0);
    });
  });

  test("удалённый комментарий задачи: текст из уведомлений уходит", async () => {
    await scenario(async (tx) => {
      const studio = await studioOf(tx);
      const a = await staff(tx, studio, "Анна");
      const b = await staff(tx, studio, "Борис");
      await as(tx, a);
      const [{ r }] = await tx`select task_create(${{ title: "Отчёт", assignees: [b] }}::jsonb) as r`;
      const task = (r as { tasks: { id: string; number: number }[] }).tasks[0];
      await asServer(tx);
      await tx`update notif_items set read_at = now() where user_id = ${b}`;
      await as(tx, a);
      const [{ x }] = await tx`select task_comment_add(${task.id}, 'Зарплата 100') as x`;
      const comment = x as { id: string };
      const link = `/tasks/${task.number}?comment=${comment.id}`;
      await asServer(tx);
      expect(await tx`select 1 from notif_items where user_id = ${b} and url = ${link}`).toHaveLength(1);
      await as(tx, a);
      await tx`select task_comment_delete(${comment.id})`;
      await asServer(tx);
      expect(await tx`select 1 from notif_items where user_id = ${b} and url = ${link}`).toHaveLength(0);
    });
  });
});
