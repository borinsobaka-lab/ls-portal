/**
 * Правки владельца 2026-12-23 (db/migrations/2026-12-24_task_chat_owner_fixes.sql):
 * «Избранное» без «Сообщение удалено» в превью, пояс «автоматически»,
 * упоминания в комментариях задач, чужие регулярные задачи, шаблоны.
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

describe.skipIf(!url)("правки задач и чатов 2026-12-23 (база)", () => {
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

  async function as(tx: Tx, userId: string) {
    await tx`reset role`;
    await tx`select set_config('request.jwt.claim.sub', ${userId}::text, true)`;
    await tx`set local role authenticated`;
  }
  async function asServer(tx: Tx) {
    await tx`reset role`;
    await tx`select set_config('request.jwt.claim.sub', '', true)`;
  }

  async function people(tx: Tx) {
    studio = null;
    const a = await staff(tx, "Анна Постановщик");
    const b = await staff(tx, "Борис Исполнитель");
    const c = await staff(tx, "Вера Соисполнитель");
    const d = await staff(tx, "Глеб Посторонний");
    return { a, b, c, d };
  }

  const create = async (tx: Tx, p: Record<string, unknown>) => {
    const [{ r }] = await tx`select task_create(${p}::jsonb) as r`;
    return r as { tasks: { id: string; number: number }[]; batch_id: string | null };
  };
  const mention = (id: string, name: string) => `[@${name}](mention:${id})`;
  const feed = async (tx: Tx, user: string) => {
    await asServer(tx);
    return (await tx`select title, body, url from notif_items
                      where user_id = ${user} and kind = 'task.comment' order by created_at`) as {
      title: string;
      body: string;
      url: string;
    }[];
  };

  test("«Избранное»: удалённое не остаётся в превью", async () => {
    await scenario(async (tx) => {
      const { a } = await people(tx);
      await as(tx, a);
      const [{ id }] = await tx`select chat_open_self() as id`;
      const send = async (t: string) => {
        const [{ r }] = await tx`select chat_send(${id}, null, ${t}) as r`;
        return r as { id: string };
      };
      await send("первое");
      const m = await send("второе");
      await tx`select chat_delete_message(${m.id})`;
      const row = (await tx`select * from chat_list()`).find((r: { id: string }) => r.id === id);
      expect(row.last_message.text).toBe("первое");
    });
  });

  test("пояс: по умолчанию автоматически, выбранный — вручную", async () => {
    await scenario(async (tx) => {
      const { a } = await people(tx);
      await as(tx, a);
      const settings = async () => {
        const [{ s }] = await tx`select portal_settings_get() as s`;
        return [s.timezone, s.timezone_auto];
      };
      expect(await settings()).toEqual(["Europe/Moscow", true]);
      await tx`select portal_settings_save(${{ timezone: "Asia/Tbilisi", timezone_auto: true }}::jsonb)`;
      expect(await settings()).toEqual(["Asia/Tbilisi", true]);
      await tx`select portal_settings_save(${{ timezone: "Asia/Omsk" }}::jsonb)`;
      expect(await settings()).toEqual(["Asia/Omsk", false]);
    });
  });

  test("упоминание: уведомление, наблюдатель, без повтора при правке", async () => {
    await scenario(async (tx) => {
      const { a, b, c, d } = await people(tx);
      await as(tx, a);
      const { tasks } = await create(tx, { title: "Акция", assignees: [b], watchers: [c] });
      const task = tasks[0].id;
      // Исполнитель зовёт постороннего — тот становится наблюдателем.
      await as(tx, b);
      const text = `${mention(d, "Глеб Посторонний")}, посмотри`;
      const [{ r }] = await tx`select task_comment_add(${task}, ${text}) as r`;
      expect(await feed(tx, d)).toEqual([
        {
          title: "Борис Исполнитель · Акция",
          body: "Вас упомянули: @Глеб Посторонний, посмотри",
          url: `/tasks/${tasks[0].number}?comment=${r.id}`,
        },
      ]);
      const [{ role }] =
        await tx`select role from task_members where task_id = ${task} and user_id = ${d}`;
      expect(role).toBe("watcher");
      // Правка: прежнему упомянутому — ничего, новому — уведомление.
      await as(tx, b);
      await tx`select task_comment_edit(${r.id}, ${`${text} ${mention(c, "Вера Соисполнитель")}`})`;
      expect((await feed(tx, d)).length).toBe(1);
      expect((await feed(tx, c)).filter((n) => n.body.startsWith("Вас упомянули")).length).toBe(1);
    });
  });

  test("упоминание: наблюдатель посторонних не приводит", async () => {
    await scenario(async (tx) => {
      const { a, b, c, d } = await people(tx);
      await as(tx, a);
      const { tasks } = await create(tx, { title: "Акция", assignees: [b], watchers: [c] });
      await as(tx, c);
      await tx`select task_comment_add(${tasks[0].id}, ${mention(d, "Глеб")})`;
      expect(await feed(tx, d)).toEqual([]);
      const left =
        await tx`select 1 from task_members where task_id = ${tasks[0].id} and user_id = ${d}`;
      expect(left.length).toBe(0);
    });
  });

  test("регулярные: свои и те, где я участник; чужую не изменить", async () => {
    await scenario(async (tx) => {
      const { a, b, c } = await people(tx);
      await as(tx, a);
      const save = async (id: string | null, active = true) => {
        const [{ r }] = await tx`select task_recurrence_save(${id}::uuid, ${{
          task: { title: "Отчёт", assignees: [b] },
          rule: { freq: "daily" },
          at_time: "09:00",
          tz: "Europe/Moscow",
          mode: "wait",
          active,
        }}::jsonb) as r`;
        return r;
      };
      await save(null);
      const mine = async (u: string) => {
        await as(tx, u);
        const [{ l }] = await tx`select task_recurrences_list() as l`;
        return (l as { id: string; mine: boolean; my_role: string | null }[]).map((x) => [
          x.mine,
          x.my_role,
        ]);
      };
      expect(await mine(a)).toEqual([[true, null]]);
      expect(await mine(b)).toEqual([[false, "assignee"]]);
      expect(await mine(c)).toEqual([]);
      const [{ id }] = await (async () => {
        await asServer(tx);
        return tx`select id from task_recurrences where owner_id = ${a}`;
      })();
      await as(tx, b);
      expect(await failure(tx, () => save(id))).toContain("recurrence_forbidden");
      // Выключенная владельцем у исполнителя не видна.
      await as(tx, a);
      await save(id, false);
      expect(await mine(b)).toEqual([]);
    });
  });

  test("шаблоны: личный — только свой, проекта — участникам, общий — администратору", async () => {
    await scenario(async (tx) => {
      const { a, b, c } = await people(tx);
      const save = async (p: Record<string, unknown>, id: string | null = null) => {
        const [{ r }] = await tx`select task_template_save(${id}::uuid, ${p}::jsonb) as r`;
        return r as string;
      };
      const mine = async (u: string) => {
        await as(tx, u);
        const [{ l }] = await tx`select task_templates_list() as l`;
        return (l as { name: string; can_edit: boolean; task: Record<string, unknown> }[]).map(
          (x) => [x.name, x.can_edit],
        );
      };
      await as(tx, a);
      const id = await save({
        name: "Открытие",
        task: { title: "Открыть клуб", assignees: [b], deadline_days: 1, deadline: "2026-01-01" },
      });
      const [{ l }] = await tx`select task_templates_list() as l`;
      expect(l[0].task).toEqual({ title: "Открыть клуб", assignees: [b], deadline_days: 1 });
      expect(await mine(b)).toEqual([]);
      expect(await failure(tx, () => save({ name: "Чужой", task: { title: "x" } }, id))).toContain(
        "template_forbidden",
      );
      expect(await failure(tx, () => tx`select task_template_delete(${id})`)).toContain(
        "template_forbidden",
      );
      const shared = { name: "Общий", scope: "shared", task: { title: "x" } };
      expect(await failure(tx, () => save(shared))).toContain("template_forbidden");
      expect(await failure(tx, () => save({ name: " ", task: { title: "x" } }))).toContain(
        "template_name_invalid",
      );

      // Проект: ведёт a, участник b — видит, но не правит; c — не видит.
      await as(tx, a);
      const [{ project }] = await tx`select task_project_save(null, ${{
        title: "Клуб",
        members: [b],
      }}::jsonb) as project`;
      await save({ name: "Проекта", scope: "project", project_id: project, task: { title: "x" } });
      expect(await mine(b)).toEqual([["Проекта", false]]);
      expect(await mine(c)).toEqual([]);
      expect(
        await failure(tx, () =>
          save({ name: "Я тоже", scope: "project", project_id: project, task: { title: "x" } }),
        ),
      ).toContain("template_forbidden");
      expect((await mine(a)).length).toBe(2);
    });
  });
});
