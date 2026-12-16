/**
 * Тесты «Сообщить об ошибке» (db/migrations/2026-11-01_portal_bug_reports.sql):
 * отправляет только человек портала, таблица закрыта браузеру, читает и
 * отмечает только суперадминистратор (portal.admin), лимит в час.
 * Вложения (db/migrations/2026-12-16_zz_bug_report_files.sql): только своя папка
 * бакета bug-reports, не больше 5, читает автор и portal.admin, удаление
 * уносит файлы.
 *
 * Нужна база с полной схемой — как для db/knowledge-base.test.ts:
 *   bash db/test/build-schema.sh postgres://postgres@localhost:5432/base40_test
 *   TEST_SCHEMA_DATABASE_URL=postgres://postgres@localhost:5432/base40_test bun test db
 * Без переменной тесты пропускаются. Каждый сценарий откатывается.
 */
import { SQL } from "bun";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

const url = process.env.TEST_SCHEMA_DATABASE_URL;

type Tx = SQL;

class Rollback extends Error {}

describe.skipIf(!url)("сообщения об ошибках (база)", () => {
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

  async function staff(tx: Tx, name = "Сотрудник"): Promise<string> {
    const [{ id: studioId }] =
      await tx`insert into studios (name, format) values ('Тест', 'packages') returning id`;
    const id = await user(tx);
    await tx`insert into user_roles (user_id, studio_id, role) values (${id}, ${studioId}, 'admin'::app_role)`;
    await tx`insert into profiles (id, studio_id, full_name, email) values (${id}, ${studioId}, ${name}, 'staff@example.com')
             on conflict (id) do update set full_name = excluded.full_name, email = excluded.email`;
    return id;
  }

  async function superadmin(tx: Tx): Promise<string> {
    const id = await user(tx);
    await tx`set local session_replication_role = replica`;
    await tx`insert into access_user_rights (user_id, portal, rights) values (${id}, true, '{portal.admin}')`;
    await tx`set local session_replication_role = origin`;
    return id;
  }

  async function as(tx: Tx, userId: string) {
    await tx`select set_config('request.jwt.claim.sub', ${userId}::text, true)`;
    await tx`set local role authenticated`;
  }
  async function asServer(tx: Tx) {
    await tx`reset role`;
    await tx`select set_config('request.jwt.claim.sub', '', true)`;
  }

  const submit = (tx: Tx, message = "Не открывается статья") =>
    tx`select portal_bug_report_submit('/kb/1', 'База знаний', ${message}, '1.40', 'UA', '390×844') as id`;

  test("сотрудник отправляет, снимок имени и страницы", async () => {
    await scenario(async (tx) => {
      const s = await staff(tx, "Иванова Анна");
      await as(tx, s);
      const [{ id }] = await submit(tx);
      expect(id).toBeTruthy();
      await asServer(tx);
      const [row] = await tx`select * from portal_bug_reports where id = ${id}`;
      expect(row.user_id).toBe(s);
      expect(row.author_name).toBe("Иванова Анна");
      expect(row.author_email).toBe("staff@example.com");
      expect(row.page_path).toBe("/kb/1");
      expect(row.viewport).toBe("390×844");
      expect(row.resolved_at).toBeNull();
    });
  });

  test("не человек портала и пустой текст — отказ", async () => {
    await scenario(async (tx) => {
      const stranger = await user(tx);
      await as(tx, stranger);
      expect(await failure(tx, () => submit(tx))).toContain("forbidden");
      await asServer(tx);
      const s = await staff(tx);
      await as(tx, s);
      expect(await failure(tx, () => submit(tx, "   "))).toContain("bug_report_empty");
    });
  });

  test("таблица закрыта браузеру, список — только суперадминистратору", async () => {
    await scenario(async (tx) => {
      const s = await staff(tx);
      const admin = await superadmin(tx);
      await as(tx, s);
      const [{ id }] = await submit(tx);
      expect(await failure(tx, () => tx`select * from portal_bug_reports`)).toContain("permission");
      expect(await failure(tx, () => tx`select * from portal_bug_reports_list(null)`)).toContain(
        "forbidden",
      );
      expect(
        await failure(tx, () => tx`select portal_bug_report_resolve(${id}, true)`),
      ).toContain("forbidden");
      const [{ n: zero }] = await tx`select portal_bug_reports_open_count() as n`;
      expect(zero).toBe(0);

      await asServer(tx);
      await as(tx, admin);
      const [{ n }] = await tx`select portal_bug_reports_open_count() as n`;
      expect(n).toBeGreaterThanOrEqual(1);
      const open = await tx`select id from portal_bug_reports_list('open')`;
      expect(open.map((r: { id: string }) => r.id)).toContain(id);

      await tx`select portal_bug_report_resolve(${id}, true)`;
      const resolved = await tx`select id, resolved_at from portal_bug_reports_list('resolved')`;
      expect(resolved.map((r: { id: string }) => r.id)).toContain(id);
      const stillOpen = await tx`select id from portal_bug_reports_list('open')`;
      expect(stillOpen.map((r: { id: string }) => r.id)).not.toContain(id);

      await tx`select portal_bug_report_resolve(${id}, false)`;
      await tx`select portal_bug_report_delete(${id})`;
      const all = await tx`select id from portal_bug_reports_list(null)`;
      expect(all.map((r: { id: string }) => r.id)).not.toContain(id);
    });
  });

  test("не больше 20 сообщений в час", async () => {
    await scenario(async (tx) => {
      const s = await staff(tx);
      await as(tx, s);
      for (let i = 0; i < 20; i++) await submit(tx, `Ошибка ${i}`);
      expect(await failure(tx, () => submit(tx))).toContain("bug_report_rate_limit");
    });
  });

  const submitWith = (tx: Tx, files: unknown, message = "Смотрите видео") =>
    tx`select portal_bug_report_submit('/kb/1', 'База знаний', ${message}, '1.40', 'UA', '390×844',
         (${JSON.stringify(files)}::text)::jsonb) as id`;

  test("вложения: только своя папка, не больше 5, список отдаёт их", async () => {
    await scenario(async (tx) => {
      const s = await staff(tx);
      const other = await staff(tx);
      const admin = await superadmin(tx);
      await as(tx, s);
      const own = (n: number) => ({
        path: `${s}/f${n}.png`,
        name: `Скрин ${n}.png`,
        mime: "image/png",
        size: 1000,
        thumb: `${s}/f${n}.png.thumb.webp`,
        width: 800,
        height: 600,
        junk: "x",
      });
      const files = [
        own(1),
        { path: `${other}/chuzhoy.png`, name: "чужой", mime: "image/png" },
        { path: `${s}/../${other}/x.png`, name: "обход" },
        { path: `${s}/v.mp4`, name: "Видео.mp4", mime: "video/mp4", size: 5, thumb: `${other}/t.webp` },
        own(2),
        own(3),
        own(4),
        own(5),
      ];
      const [{ id }] = await submitWith(tx, files);
      // Без текста, но с файлом — принимается.
      const [{ id: id2 }] = await submitWith(tx, [own(6)], "  ");
      expect(id2).toBeTruthy();
      expect(await failure(tx, () => submitWith(tx, [], "  "))).toContain("bug_report_empty");

      await asServer(tx);
      await as(tx, admin);
      const rows = await tx`select id, attachments from portal_bug_reports_list(null)`;
      const row = rows.find((r: { id: string }) => r.id === id);
      const att = row.attachments as Record<string, unknown>[];
      expect(att.length).toBe(5);
      expect(att[0]).toEqual({
        path: `${s}/f1.png`,
        name: "Скрин 1.png",
        mime: "image/png",
        size: 1000,
        thumb: `${s}/f1.png.thumb.webp`,
        width: 800,
        height: 600,
      });
      expect(att[1]).toEqual({ path: `${s}/v.mp4`, name: "Видео.mp4", mime: "video/mp4", size: 5 });
      expect(att.some((a) => String(a.path).startsWith(other))).toBe(false);
    });
  });

  test("файлы бакета: пишет в свою папку, читает автор и суперадминистратор", async () => {
    await scenario(async (tx) => {
      const s = await staff(tx);
      const other = await staff(tx);
      const admin = await superadmin(tx);
      const stranger = await user(tx);
      const check = async (who: string, name: string, write: boolean) => {
        await asServer(tx);
        await as(tx, who);
        const [{ ok }] = await tx`select bug_report_file_allowed(${name}, ${write}) as ok`;
        return ok as boolean;
      };
      expect(await check(s, `${s}/a.png`, true)).toBe(true);
      expect(await check(s, `${other}/a.png`, true)).toBe(false);
      expect(await check(s, `${other}/a.png`, false)).toBe(false);
      expect(await check(admin, `${s}/a.png`, false)).toBe(true);
      expect(await check(admin, `${s}/a.png`, true)).toBe(false);
      expect(await check(stranger, `${stranger}/a.png`, true)).toBe(false);
    });
  });

  test("удаление сообщения уносит файлы, неприложенные — в уборку", async () => {
    await scenario(async (tx) => {
      const s = await staff(tx);
      const admin = await superadmin(tx);
      await as(tx, s);
      const [{ id }] = await submitWith(tx, [
        { path: `${s}/a.png`, name: "a.png", mime: "image/png", thumb: `${s}/a.png.thumb.webp` },
      ]);
      await asServer(tx);
      await tx`insert into storage.objects (bucket_id, name, created_at) values
                 ('bug-reports', ${`${s}/a.png`}, now() - interval '3 days'),
                 ('bug-reports', ${`${s}/lost.mp4`}, now() - interval '3 days')`;
      const [{ ref }] = await tx`select storage_file_referenced('bug-reports', ${`${s}/a.png`}) as ref`;
      expect(ref).toBe(true);
      const gc = await tx`select name from storage_gc_candidates(5000) where bucket_id = 'bug-reports'`;
      const names = gc.map((r: { name: string }) => r.name);
      expect(names).toContain(`${s}/lost.mp4`);
      expect(names).not.toContain(`${s}/a.png`);

      await as(tx, admin);
      await tx`select portal_bug_report_delete(${id})`;
      await asServer(tx);
      const q = await tx`select name from storage_purge_queue where bucket_id = 'bug-reports'`;
      const queued = q.map((r: { name: string }) => r.name);
      expect(queued).toContain(`${s}/a.png`);
      expect(queued).toContain(`${s}/a.png.thumb.webp`);
    });
  });
});
