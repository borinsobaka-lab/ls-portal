/**
 * Тесты счётчиков каркаса одним запросом и событий «пересчитай счётчики»
 * (db/migrations/2026-12-15_zz_shell_counts.sql).
 *
 * Нужна база с полной схемой — как для db/notifications.test.ts:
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

describe.skipIf(!url)("счётчики каркаса (база)", () => {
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
      const [{ id }] =
        await tx`insert into studios (name, format) values ('Тест', 'packages') returning id`;
      studio = id;
    }
    const id = await user(tx);
    await tx`insert into user_roles (user_id, studio_id, role) values (${id}, ${studio}, 'admin'::app_role)`;
    await tx`insert into profiles (id, studio_id, full_name, email) values (${id}, ${studio}, ${name}, 'x@example.com')
             on conflict (id) do update set full_name = excluded.full_name`;
    await tx`insert into portal_users (user_id) values (${id}) on conflict do nothing`;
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
    await tx`reset role`;
    await tx`select set_config('request.jwt.claim.sub', ${userId}::text, true)`;
    await tx`set local role authenticated`;
  }
  async function asServer(tx: Tx) {
    await tx`reset role`;
    await tx`select set_config('request.jwt.claim.sub', '', true)`;
  }

  const counts = async (tx: Tx, parts: string[] | null = null) => {
    const [{ r }] = parts
      ? await tx`select portal_shell_counts(${parts}::text[]) as r`
      : await tx`select portal_shell_counts() as r`;
    return r as Record<string, unknown>;
  };

  /** События «shell» человеку — какие части просили пересчитать. */
  const shellEvents = async (tx: Tx, to: string) => {
    await asServer(tx);
    const rows = (await tx`select payload from realtime.messages
                            where topic = ${"user:" + to} and event = 'shell' order by id`) as {
      payload: { type: string; parts: string[] };
    }[];
    return rows.map((r) => r.payload.parts.join(","));
  };

  /** У Бориса: непрочитанный чат, новая задача, приглашение, уведомления. */
  async function busy(tx: Tx) {
    studio = null;
    const a = await staff(tx, "Анна");
    const b = await staff(tx, "Борис");
    await as(tx, a);
    const [{ id: chat }] = await tx`select chat_open_direct(${b}) as id`;
    await tx`select chat_send(${chat}, ${doc("Привет")}::jsonb, 'Привет', null, '[]'::jsonb, null)`;
    const [{ r: created }] =
      await tx`select task_create(${{ title: "Отчёт", assignees: [b], requires_review: true }}::jsonb) as r`;
    const task = (created as { tasks: { id: string; number: number }[] }).tasks[0];
    const start = new Date(Date.now() + 86400_000);
    await tx`select cal_event_save(null, ${{
      title: "Планёрка",
      starts_at: start.toISOString(),
      ends_at: new Date(start.getTime() + 3600_000).toISOString(),
      attendees: [b],
    }}::jsonb)`;
    return { a, b, chat: chat as string, task };
  }

  test("один ответ совпадает с отдельными функциями", async () => {
    await scenario(async (tx) => {
      const { a, b, task } = await busy(tx);
      // Борис сдаёт задачу на проверку — у Анны «на проверке».
      await as(tx, b);
      await tx`select task_set_status(${task.id}, 'complete', null)`;

      for (const who of [a, b]) {
        await as(tx, who);
        const all = await counts(tx);
        const [{ n: notifications }] = await tx`select notif_unread_count() as n`;
        const [{ r: chats }] = await tx`select chat_unread_summary() as r`;
        const [{ r: tasks }] = await tx`select task_counters() as r`;
        const [{ r: calendar }] = await tx`select cal_counters() as r`;
        const [{ r: academy }] = await tx`select acad_access() as r`;
        expect(all).toEqual({ notifications, chats, tasks, calendar, academy, bugs: null });
      }

      // Цифры не нулевые: сценарий и правда что-то считает.
      await as(tx, b);
      const mine = await counts(tx);
      expect(mine.chats).toMatchObject({ chats: 1 });
      expect(mine.calendar).toEqual({ invites: 1 });
      expect(Number(mine.notifications)).toBeGreaterThan(0);
      await as(tx, a);
      expect((await counts(tx)).tasks).toMatchObject({ review: 1 });
    });
  });

  test("только запрошенные части; неизвестная часть пропускается", async () => {
    await scenario(async (tx) => {
      const { b } = await busy(tx);
      await as(tx, b);
      const some = await counts(tx, ["chats", "нет-такой", "calendar"]);
      expect(Object.keys(some).sort()).toEqual(["calendar", "chats"]);
      expect(some.calendar).toEqual({ invites: 1 });
      expect(await counts(tx, [])).toEqual({});
    });
  });

  test("сообщения об ошибках — только суперадминистратору, остальным null", async () => {
    await scenario(async (tx) => {
      studio = null;
      const s = await staff(tx, "Анна");
      const admin = await superadmin(tx);
      await as(tx, s);
      await tx`select portal_bug_report_submit('/kb/1', 'База знаний', 'Не открывается', '2.8', 'UA', '390×844')`;
      expect((await counts(tx, ["bugs"])).bugs).toBeNull();

      await as(tx, admin);
      const [{ n }] = await tx`select portal_bug_reports_open_count() as n`;
      expect(n).toBe(1);
      expect((await counts(tx)).bugs).toBe(1);
    });
  });

  test("постороннему и без входа — отказ", async () => {
    await scenario(async (tx) => {
      const stranger = await user(tx);
      await as(tx, stranger);
      expect(await failure(tx, () => tx`select portal_shell_counts()`)).toContain("forbidden");
      await tx`reset role`;
      await tx`select set_config('request.jwt.claim.sub', '', true)`;
      await tx`set local role authenticated`;
      expect(await failure(tx, () => tx`select portal_shell_counts()`)).toContain("forbidden");
      await tx`reset role`;
      await tx`set local role anon`;
      expect(await failure(tx, () => tx`select portal_shell_counts()`)).toContain("permission");
      // Событие от имени человека не послать.
      await as(tx, stranger);
      expect(
        await failure(tx, () => tx`select portal_shell_broadcast(${stranger}, '{tasks}')`),
      ).toContain("permission");
    });
  });

  test("уведомления прочитаны — событие своим устройствам", async () => {
    await scenario(async (tx) => {
      const { b } = await busy(tx);
      expect(await shellEvents(tx, b)).toEqual([]);
      await as(tx, b);
      const [{ n }] = await tx`select notif_mark_read(null) as n`;
      expect(n).toBeGreaterThan(0);
      expect(await shellEvents(tx, b)).toEqual(["notifications"]);
      // Читать больше нечего — события нет.
      await as(tx, b);
      await tx`select notif_mark_read(null)`;
      expect(await shellEvents(tx, b)).toEqual(["notifications"]);
    });
  });

  test("задача открыта — «есть новое» гаснет, событие один раз", async () => {
    await scenario(async (tx) => {
      const { a, b, task } = await busy(tx);
      await as(tx, b);
      expect((await counts(tx, ["tasks"])).tasks).toMatchObject({ unseen: 1 });
      await tx`select task_get(${task.number})`;
      expect((await counts(tx, ["tasks"])).tasks).toMatchObject({ unseen: 0 });
      expect(await shellEvents(tx, b)).toEqual(["tasks"]);
      // Повторное открытие и открытие автором (у него нового нет) — без события.
      await as(tx, b);
      await tx`select task_get(${task.number})`;
      await as(tx, a);
      await tx`select task_get(${task.number})`;
      expect(await shellEvents(tx, b)).toEqual(["tasks"]);
      expect(await shellEvents(tx, a)).toEqual([]);
    });
  });

  test("тишина чата — событие себе, счётчик переезжает в «без звука»", async () => {
    await scenario(async (tx) => {
      const { a, b, chat } = await busy(tx);
      const chatEvents = async (to: string) => {
        await asServer(tx);
        return (
          (await tx`select payload from realtime.messages
                     where topic = ${"user:" + to} and event = 'chat'
                       and payload->>'type' = 'chat' order by id`) as {
            payload: { chat_id: string };
          }[]
        ).map((r) => r.payload.chat_id);
      };
      const before = (await chatEvents(b)).length;
      const beforeA = (await chatEvents(a)).length;
      await as(tx, b);
      await tx`select chat_set_notify(${chat}, 'none', null)`;
      expect((await counts(tx, ["chats"])).chats).toEqual({ chats: 0, muted: 1, messages: 0, projects: {} });
      expect((await chatEvents(b)).slice(before)).toEqual([chat]);
      // Собеседнику чужая тишина не интересна.
      expect((await chatEvents(a)).length).toBe(beforeA);
    });
  });

  test("сообщение об ошибке пришло и разобрано — событие суперадминистраторам", async () => {
    await scenario(async (tx) => {
      studio = null;
      const s = await staff(tx, "Анна");
      const admin = await superadmin(tx);
      await as(tx, s);
      const [{ id }] =
        await tx`select portal_bug_report_submit('/kb/1', 'База знаний', 'Не открывается', '2.8', 'UA', '390×844') as id`;
      expect(await shellEvents(tx, admin)).toEqual(["bugs"]);
      expect(await shellEvents(tx, s)).toEqual([]);
      await as(tx, admin);
      await tx`select portal_bug_report_resolve(${id}, true)`;
      expect(await shellEvents(tx, admin)).toEqual(["bugs", "bugs"]);
    });
  });

  async function client(tx: Tx, studioId: string): Promise<string> {
    const [{ id }] =
      await tx`insert into clients (studio_id, full_name) values (${studioId}, 'Клиент') returning id`;
    return id as string;
  }

  test("счётчики клуба — часть общего запроса, по RLS вызывающего", async () => {
    await scenario(async (tx) => {
      studio = null;
      const a = await staff(tx, "Анна");
      const own = studio!;
      const [{ id: other }] =
        await tx`insert into studios (name, format) values ('Чужой', 'packages') returning id`;
      const outsider = await user(tx);
      await tx`insert into user_roles (user_id, studio_id, role) values (${outsider}, ${other}, 'admin'::app_role)`;
      await tx`insert into portal_users (user_id) values (${outsider}) on conflict do nothing`;
      const [{ id: trainer }] =
        await tx`insert into trainers (full_name) values ('Тренер') returning id`;

      await asServer(tx);
      for (const s of [own, own, other]) {
        await tx`insert into feedback (studio_id, topic, message, status, source)
                 values (${s}, 'other', 'Текст', 'pending', 'link')`;
        await tx`insert into nps_responses (studio_id, score, survey_type) values (${s}, 9, 'general')`;
        await tx`insert into client_requests (studio_id, client_id, kind)
                 values (${s}, ${await client(tx, s)}, 'diagnostic')`;
        await tx`insert into client_trainer_comments (trainer_id, studio_id, message) values (${trainer}, ${s}, 'Спасибо')`;
      }
      // Ответ, внесённый сервером, триггер считает прочитанным — снимаем отметку.
      await tx`set local session_replication_role = replica`;
      await tx`update nps_responses set read_at = null`;
      await tx`set local session_replication_role = origin`;
      await tx`update feedback set status = 'resolved' where id = (select id from feedback where studio_id = ${own} limit 1)`;

      const club = async (parts: string[] | null, scope: unknown) => {
        const [{ r }] =
          await tx`select portal_shell_counts_v2(${parts}::text[], ${JSON.stringify(scope)}::text::jsonb) as r`;
        return r as Record<string, unknown>;
      };

      await as(tx, a);
      const scope = { feedback: [own, other], nps: [own, other], requests: [own, other] };
      // Чужой клуб в просьбе ничего не открывает: считает RLS.
      const got = await club(["club"], scope);
      const [{ n: fb }] =
        await tx`select count(*)::int as n from feedback where status = 'pending'`;
      const [{ n: nps }] =
        await tx`select count(*)::int as n from nps_responses where read_at is null`;
      const [{ n: req }] =
        await tx`select count(*)::int as n from client_requests where processed_at is null`;
      expect(fb).toBe(1);
      expect(nps).toBe(2);
      expect(req).toBe(2);
      // Комментарии о тренерах RLS открывает любому сотруднику — клубы режет просьба.
      expect(got).toEqual({ club: { feedback: 1, comments: 3, requests: 2, nps: 2 } });
      expect((await club(["club"], { feedback: [own] })).club).toMatchObject({ comments: 2 });
      // Раздела нет в просьбе — ноль; прежние части приходят тем же ответом.
      const mixed = await club(["notifications", "club"], { requests: [own] });
      expect(mixed.club).toEqual({ feedback: 0, comments: 0, requests: 2, nps: 0 });
      expect(mixed.notifications).toBe((await counts(tx, ["notifications"])).notifications);
      // Без частей — все, включая клуб.
      expect(Object.keys(await club(null, scope)).sort()).toEqual(
        ["academy", "bugs", "calendar", "chats", "club", "notifications", "tasks"].sort(),
      );

      await as(tx, outsider);
      expect((await club(["club"], scope)).club).toMatchObject({
        feedback: 1,
        requests: 1,
        nps: 1,
      });

      // Не человек портала — отказ, как у прежней функции.
      await asServer(tx);
      const stranger = await user(tx);
      await as(tx, stranger);
      expect(await failure(tx, () => club(["club"], scope))).toContain("forbidden");
    });
  });

  test("строки клуба изменились — событие сотрудникам этого клуба", async () => {
    await scenario(async (tx) => {
      studio = null;
      const a = await staff(tx, "Анна");
      const own = studio!;
      const [{ id: other }] =
        await tx`insert into studios (name, format) values ('Чужой', 'packages') returning id`;
      const outsider = await user(tx);
      await tx`insert into user_roles (user_id, studio_id, role) values (${outsider}, ${other}, 'admin'::app_role)`;
      const admin = await superadmin(tx);

      await asServer(tx);
      // Три строки одной командой — одно событие.
      const person = await client(tx, own);
      await tx`insert into client_requests (studio_id, client_id, kind)
               select ${own}::uuid, ${person}::uuid, 'diagnostic' from generate_series(1, 3)`;
      expect(await shellEvents(tx, a)).toEqual(["club"]);
      expect(await shellEvents(tx, outsider)).toEqual([]);
      expect(await shellEvents(tx, admin)).toEqual([]);

      await tx`update client_requests set processed_at = now() where studio_id = ${own}`;
      expect(await shellEvents(tx, a)).toEqual(["club", "club"]);
      await tx`delete from client_requests where studio_id = ${own}`;
      expect(await shellEvents(tx, a)).toEqual(["club", "club", "club"]);

      await tx`insert into feedback (studio_id, topic, message, status, source)
               values (${other}, 'other', 'Текст', 'pending', 'link')`;
      expect(await shellEvents(tx, outsider)).toEqual(["club"]);
      await tx`insert into nps_responses (studio_id, score, survey_type) values (${other}, 9, 'general')`;
      expect(await shellEvents(tx, outsider)).toEqual(["club", "club"]);

      // Строка без клуба — суперадминистраторам.
      await tx`insert into nps_responses (studio_id, score, survey_type) values (null, 9, 'general')`;
      expect(await shellEvents(tx, admin)).toEqual(["club"]);
      expect(await shellEvents(tx, a)).toEqual(["club", "club", "club"]);
    });
  });

  test("событие задачи несёт автора: своё эхо портал отличает от чужого", async () => {
    await scenario(async (tx) => {
      const { a, b, task } = await busy(tx);
      const taskEvents = async (to: string) => {
        await asServer(tx);
        return (
          (await tx`select payload from realtime.messages
                     where topic = ${"user:" + to} and event = 'task' order by id`) as {
            payload: { task_id: string; number: number; by: string | null };
          }[]
        ).map((r) => r.payload);
      };
      // Постановка — событие обоим, автор — Анна.
      const created = (await taskEvents(b)).at(-1)!;
      expect(created).toMatchObject({ task_id: task.id, number: Number(task.number), by: a });
      await as(tx, b);
      await tx`select task_set_status(${task.id}, 'start', null)`;
      expect((await taskEvents(a)).at(-1)!.by).toBe(b);
      expect((await taskEvents(b)).at(-1)!.by).toBe(b);
    });
  });
});
