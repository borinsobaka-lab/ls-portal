/**
 * Тесты раздела «Разработка» (db/migrations/2026-12-16_zzz_dev_section.sql):
 * доска заявок со статусами, видит суперадминистратор и фокус-группа
 * (preview.dev), переносит только суперадминистратор, счётчик — «Новое»,
 * фокус-группа — без суперадминистраторов, вложения читает фокус-группа.
 * «Что тестировать» (2026-12-16_zzzzzz_dev_test_plans.sql): свои отметки,
 * «Закончить» — только когда отмечено всё, люди чек-листа.
 *
 * Нужна база с полной схемой — как для db/bug-reports.test.ts:
 *   bash db/test/build-schema.sh postgres://postgres@localhost:5432/base40_test
 *   TEST_SCHEMA_DATABASE_URL=postgres://postgres@localhost:5432/base40_test bun test db
 * Без переменной тесты пропускаются. Каждый сценарий откатывается.
 */
import { SQL } from "bun";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

const url = process.env.TEST_SCHEMA_DATABASE_URL;

type Tx = SQL;

class Rollback extends Error {}

describe.skipIf(!url)("раздел «Разработка» (база)", () => {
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

  async function withRights(tx: Tx, rights: string[], _name: string): Promise<string> {
    const id = await user(tx);
    await tx`set local session_replication_role = replica`;
    await tx`insert into access_user_rights (user_id, portal, rights) values (${id}, true, ${rights})`;
    await tx`set local session_replication_role = origin`;
    return id;
  }

  const submit = (tx: Tx, message = "Не открывается статья") =>
    tx`select portal_bug_report_submit('/kb/1', 'База знаний', ${message}, '1.40', 'UA', '390×844') as id`;

  test("право «Разработка» есть в блоке «Тестовые разделы»", async () => {
    const [row] = await db`select block, scope from access_permissions where key = 'preview.dev'`;
    expect(row.block).toBe("preview");
    expect(row.scope).toBe("network");
  });

  test("доска: фокус-группа видит, переносит только суперадминистратор, счётчик — «Новое»", async () => {
    await scenario(async (tx) => {
      const s = await staff(tx);
      const admin = await superadmin(tx);
      const focus = await withRights(tx, ["preview.dev"], "Фокус Анна");
      await as(tx, s);
      const [{ id }] = await submit(tx);
      expect(await failure(tx, () => tx`select * from dev_board()`)).toContain("forbidden");
      expect(await failure(tx, () => tx`select * from dev_focus_group()`)).toContain("forbidden");

      await asServer(tx);
      await as(tx, focus);
      const rows = await tx`select id, status from dev_board()`;
      expect(rows.find((r: { id: string }) => r.id === id)?.status).toBe("new");
      const [{ n: before }] = await tx`select portal_bug_reports_open_count() as n`;
      expect(before).toBeGreaterThanOrEqual(1);
      expect(
        await failure(tx, () => tx`select dev_board_set_status(${id}, 'in_progress')`),
      ).toContain("forbidden");

      await asServer(tx);
      await as(tx, admin);
      expect(await failure(tx, () => tx`select dev_board_set_status(${id}, 'oops')`)).toContain(
        "dev_bad_status",
      );
      await tx`select dev_board_set_status(${id}, 'in_progress')`;
      const [{ n: after }] = await tx`select portal_bug_reports_open_count() as n`;
      expect(after).toBe(before - 1);

      await tx`select dev_board_set_status(${id}, 'done')`;
      const [done] = await tx`select status, resolved_at from dev_board() where id = ${id}`;
      expect(done.status).toBe("done");
      expect(done.resolved_at).not.toBeNull();

      await tx`select dev_board_set_status(${id}, 'review')`;
      const [back] = await tx`select status, resolved_at from dev_board() where id = ${id}`;
      expect(back.status).toBe("review");
      expect(back.resolved_at).toBeNull();

      // Прежняя отметка «Исправлено» — тот же статус.
      await tx`select portal_bug_report_resolve(${id}, true)`;
      const [res] = await tx`select status from dev_board() where id = ${id}`;
      expect(res.status).toBe("done");
    });
  });

  test("фокус-группа — люди с правом, без суперадминистраторов", async () => {
    await scenario(async (tx) => {
      const admin = await superadmin(tx);
      const focus = await withRights(tx, ["preview.dev", "preview.chats"], "Фокус Борис");
      const other = await withRights(tx, ["preview.chats"], "Не в группе");
      await as(tx, admin);
      const ids = (await tx`select user_id from dev_focus_group()`).map(
        (r: { user_id: string }) => r.user_id,
      );
      expect(ids).toContain(focus);
      expect(ids).not.toContain(admin);
      expect(ids).not.toContain(other);
    });
  });

  test("вложения заявки читает фокус-группа, писать в чужую папку — нет", async () => {
    await scenario(async (tx) => {
      const s = await staff(tx);
      const focus = await withRights(tx, ["preview.dev"], "Фокус Вера");
      const other = await withRights(tx, ["preview.chats"], "Без раздела");
      await as(tx, focus);
      const [{ ok }] = await tx`select bug_report_file_allowed(${`${s}/a.png`}) as ok`;
      expect(ok).toBe(true);
      const [{ ok: write }] = await tx`select bug_report_file_allowed(${`${s}/a.png`}, true) as ok`;
      expect(write).toBe(false);
      await asServer(tx);
      await as(tx, other);
      const [{ ok: no }] = await tx`select bug_report_file_allowed(${`${s}/a.png`}) as ok`;
      expect(no).toBe(false);
    });
  });

  test("«Что тестировать»: свои отметки, «Закончить» после всех пунктов, кто тестирует", async () => {
    await scenario(async (tx) => {
      const s = await staff(tx);
      const focus = await withRights(tx, ["preview.dev"], "Фокус Галя");
      const second = await withRights(tx, ["preview.dev"], "Фокус Дима");
      await as(tx, s);
      expect(await failure(tx, () => tx`select dev_tests()`)).toContain("forbidden");

      await asServer(tx);
      await as(tx, focus);
      const [{ plans }] = await tx`select dev_tests() as plans`;
      type Plan = {
        id: string;
        title: string;
        finished_at: string | null;
        items: { id: string; checked: boolean }[];
        people: { user_id: string; checked: number; finished_at: string | null }[];
      };
      const chats = (plans as Plan[]).find((p) => p.title === "Чаты")!;
      expect(chats.items.length).toBeGreaterThanOrEqual(5);
      expect(chats.items.every((i) => !i.checked)).toBe(true);
      expect(chats.people.map((p) => p.user_id)).toContain(second);

      const [first, ...rest] = chats.items;
      await tx`select dev_test_check(${first.id}, true)`;
      await tx`select dev_test_check(${first.id}, true)`;
      expect(await failure(tx, () => tx`select dev_test_finish(${chats.id}, true)`)).toContain(
        "dev_test_incomplete",
      );
      for (const i of rest) await tx`select dev_test_check(${i.id}, true)`;
      await tx`select dev_test_finish(${chats.id}, true)`;
      expect(await failure(tx, () => tx`select dev_test_check(${first.id}, false)`)).toContain(
        "dev_test_finished",
      );

      // Отметки — свои: у коллеги ничего не отмечено, видно, что я закончил(а).
      await asServer(tx);
      await as(tx, second);
      const [{ plans: other }] = await tx`select dev_tests() as plans`;
      const theirs = (other as Plan[]).find((p) => p.id === chats.id)!;
      expect(theirs.finished_at).toBeNull();
      expect(theirs.items.every((i) => !i.checked)).toBe(true);
      const me = theirs.people.find((p) => p.user_id === focus)!;
      expect(me.checked).toBe(chats.items.length);
      expect(me.finished_at).not.toBeNull();

      // Вернуться к тестированию — снова можно снимать отметки.
      await asServer(tx);
      await as(tx, focus);
      await tx`select dev_test_finish(${chats.id}, false)`;
      await tx`select dev_test_check(${first.id}, false)`;
      const [{ plans: again }] = await tx`select dev_tests() as plans`;
      const mine = (again as Plan[]).find((p) => p.id === chats.id)!;
      expect(mine.finished_at).toBeNull();
      expect(mine.items.filter((i) => i.checked).length).toBe(chats.items.length - 1);
    });
  });

  test("комментарии чек-листа: два последних, вся переписка, уведомления, свои правки", async () => {
    await scenario(async (tx) => {
      const s = await staff(tx);
      const admin = await superadmin(tx);
      const a = await withRights(tx, ["preview.dev"], "Фокус Ева");
      const b = await withRights(tx, ["preview.dev"], "Фокус Зоя");
      const [{ id: plan }] = await tx`select id from dev_test_plans where key = 'chats'`;
      type Comment = { id: string; body: string; can_edit: boolean; can_delete: boolean };
      const add = async (body: string, client: string | null = null) =>
        (await tx`select dev_test_comment_add(${plan}, ${body}, ${client}) as c`)[0].c as Comment;
      const list = async (before: string | null = null, limit = 50) =>
        (await tx`select dev_test_comments_list(${plan}, ${before}, ${limit}) as p`)[0].p as {
          items: (Comment & { created_at: string })[];
          has_more: boolean;
        };
      const age = async (id: string, minutes: number) => {
        await asServer(tx);
        await tx`update dev_test_comments set created_at = now() - make_interval(mins => ${minutes}) where id = ${id}`;
      };

      // Без права — ни читать, ни писать; таблица закрыта.
      await as(tx, s);
      expect(await failure(tx, () => add("Привет"))).toContain("forbidden");
      expect(await failure(tx, () => list())).toContain("forbidden");
      expect(await failure(tx, () => tx`select * from dev_test_comments`)).toContain("denied");

      await asServer(tx);
      await as(tx, a);
      expect(await failure(tx, () => add("  \n "))).toContain("dev_comment_empty");
      expect(await failure(tx, () => add("я".repeat(5001)))).toContain("dev_comment_too_long");
      const client = crypto.randomUUID();
      const first = await add(" Удобно ", client);
      expect(first.body).toBe("Удобно");
      expect((await add("Удобно", client)).id).toBe(first.id);
      await age(first.id, 3);

      // Ответ коллеги — уведомление тому, кто здесь уже писал, себе — нет.
      await as(tx, b);
      const second = await add("А мне нет");
      await age(second.id, 2);
      const notifs =
        await tx`select user_id, body, url from notif_items where kind = 'dev.comment'`;
      expect(notifs).toHaveLength(1);
      expect(notifs[0].user_id).toBe(a);
      expect(notifs[0].url).toBe(`/dev?plan=${plan}&comment=${second.id}`);

      await as(tx, admin);
      const third = await add("Разберёмся");
      const [{ plans }] = await tx`select dev_tests() as plans`;
      const chats = plans.find((p: { id: string }) => p.id === plan);
      expect(chats.comments_count).toBe(3);
      expect(chats.comments.map((c: Comment) => c.id)).toEqual([second.id, third.id]);
      expect((await list()).items.map((c) => c.id)).toEqual([first.id, second.id, third.id]);
      const last = await list(null, 2);
      expect(last.has_more).toBe(true);
      const earlier = await list(last.items[0].created_at, 2);
      expect(earlier.items.map((c) => c.id)).toEqual([first.id]);
      expect(earlier.has_more).toBe(false);

      // Чужое не править; удалить чужое может только суперадминистратор.
      expect(await failure(tx, () => tx`select dev_test_comment_edit(${first.id}, 'x')`)).toContain(
        "forbidden",
      );
      await asServer(tx);
      await as(tx, a);
      const [{ c: edited }] =
        await tx`select dev_test_comment_edit(${first.id}, 'Очень удобно') as c`;
      expect(edited.body).toBe("Очень удобно");
      expect(edited.edited_at).not.toBeNull();
      expect(await failure(tx, () => tx`select dev_test_comment_delete(${second.id})`)).toContain(
        "forbidden",
      );
      await asServer(tx);
      await as(tx, admin);
      await tx`select dev_test_comment_delete(${third.id})`;
      await tx`select dev_test_comment_delete(${second.id})`;
      expect((await list()).items.map((c) => c.id)).toEqual([first.id]);

      // Текст удалённого в уведомлениях не остаётся.
      await asServer(tx);
      const left = await tx`select body from notif_items where kind = 'dev.comment'`;
      expect(left.every((n: { body: string }) => n.body === "Комментарий удалён")).toBe(true);
    });
  });

  test("«Готово» доски: первые 50 сделанных, дальше — dev_board_done частями", async () => {
    await scenario(async (tx) => {
      const s = await staff(tx);
      const admin = await superadmin(tx);
      await as(tx, s);
      const [{ id }] = await submit(tx);
      await asServer(tx);
      await tx`delete from portal_bug_reports where id <> ${id}`;
      await tx`insert into portal_bug_reports (user_id, author_name, page_path, message, status, status_at)
               select user_id, author_name, page_path, 'Сделано ' || g, 'done',
                      now() - make_interval(mins => g)
                 from portal_bug_reports r, generate_series(1, 120) g where r.id = ${id}`;
      await as(tx, admin);
      const board = await tx`select status from dev_board()`;
      expect(board.filter((r: { status: string }) => r.status === "done")).toHaveLength(50);
      expect(board.filter((r: { status: string }) => r.status === "new")).toHaveLength(1);
      const next = await tx`select message from dev_board_done(50, 100)`;
      expect(next).toHaveLength(70);
      expect(next[0].message).toBe("Сделано 51");
    });
  });
});
