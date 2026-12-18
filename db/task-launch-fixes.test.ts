/**
 * Тесты правок задач перед запуском на сеть
 * (db/migrations/2026-12-18_zzz_task_boards_status_fixes.sql): регулярные не
 * застревают за ждущими, «Задача завершена» постановщику и у «отдельно
 * каждому», перенос из «Входящих» — «В работе», возвращённая — снова во
 * «Входящих».
 * Вторая волна (2026-12-18_zzzz_task_notif_launch.sql,
 * …_zzzzz_task_recurring_fields.sql, …_zzzzzz_task_plan_returned.sql):
 * соисполнителю — срок и возврат, «Исполнитель записал результат», поля
 * регулярной задачи, пометка «Вернули на доработку» в «Моём плане».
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

type TaskJson = {
  id: string;
  number: number;
  title: string;
  status: string;
  deadline: string | null;
  batch_id: string | null;
  chat_id: string | null;
  my_roles: string[];
  members: { user_id: string; role: string }[];
  checklists?: { id: string; title: string; items: { id: string; text: string; assignee_id: string | null; done_at: string | null }[] }[];
  batch?: { total: number; done: number; overdue: number };
  unseen: boolean;
};

describe.skipIf(!url)("задачи: правки перед запуском (база)", () => {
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
      const [{ id }] = await tx`insert into studios (name, format) values ('Тест', 'packages') returning id`;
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
  const get = async (tx: Tx, n: number) => {
    const [{ r }] = await tx`select task_get(${n}) as r`;
    return r as TaskJson;
  };
  const list = async (tx: Tx, p: Record<string, unknown> = {}) => {
    const [{ r }] = await tx`select task_list(${p}::jsonb) as r`;
    return (r as { rows: TaskJson[] }).rows;
  };
  const notifs = async (tx: Tx, user: string) => {
    await asServer(tx);
    return (await tx`select kind, title from notif_items where user_id = ${user} order by created_at`) as {
      kind: string;
      title: string;
    }[];
  };

  const project = async (tx: Tx, p: Record<string, unknown>) => {
    const [{ id }] = await tx`select task_project_save(null, ${p}::jsonb) as id`;
    return id as string;
  };
  const projectGet = async (tx: Tx, id: string) => {
    const [{ r }] = await tx`select task_project_get(${id}) as r`;
    return r as {
      my_role: string | null;
      chat_id: string;
      members: { user_id: string; role: string; source: string }[];
      stages: { id: string; title: string; sort_mode: string }[];
    };
  };

  const status = async (tx: Tx, id: string) => {
    await asServer(tx);
    const [{ s }] = await tx`select status as s from tasks where id = ${id}`;
    return s as string;
  };

  test("регулярные: ждущие не занимают очередь — остальные ставятся", async () => {
    await scenario(async (tx) => {
      const { a, b } = await people(tx);
      await as(tx, a);
      const task = { title: "Отчёт", assignees: [b] };
      const [{ wait }] = await tx`select task_recurrence_save(null, ${{ task, rule: { freq: "daily" } }}::jsonb) as wait`;
      const [{ other }] = await tx`select task_recurrence_save(null, ${{
        task: { ...task, title: "Другая" },
        rule: { freq: "daily" },
      }}::jsonb) as other`;
      await asServer(tx);
      // Первая уже поставила задачу, та не закрыта; размножаем таких до 120 — все раньше «Другой».
      await tx`update task_recurrences set next_run_at = '2030-03-04T05:00:00Z' where id = ${wait}`;
      await tx`update task_recurrences set next_run_at = '2031-01-01T00:00:00Z' where id = ${other}`;
      await tx`select task_tick('2030-03-04T05:00:30Z')`;
      await tx`update task_recurrences set next_run_at = '2030-03-04T05:00:00Z', mode = 'wait' where id = ${wait}`;
      await tx`insert into task_recurrences
               select (jsonb_populate_record(r, jsonb_build_object('id', gen_random_uuid()))).*
                 from task_recurrences r, generate_series(1, 120) where r.id = ${wait}`;
      await tx`update task_recurrences set next_run_at = '2030-03-04T06:00:00Z' where id = ${other}`;
      const [{ t }] = await tx`select task_tick('2030-03-04T06:00:30Z') as t`;
      expect(t.recurring).toBe(1);
      const [rec] = await tx`select last_task_id from task_recurrences where id = ${other}`;
      expect(rec.last_task_id).toBeTruthy();
    });
  });

  test("«отдельно каждому»: постановщик узнаёт о завершении", async () => {
    await scenario(async (tx) => {
      const { a, b, c } = await people(tx);
      await as(tx, a);
      const r = await create(tx, { title: "Отчёт клуба", assignees: [b, c], mode: "separate" });
      expect(r.batch_id).toBeTruthy();
      await as(tx, b);
      await tx`select task_set_status(${r.tasks[0].id}, 'complete')`;
      expect((await notifs(tx, a)).map((n) => n.kind)).toContain("task.done");
    });
  });

  test("из «Входящих» — «В работе»: «Мой план» и доска проекта", async () => {
    await scenario(async (tx) => {
      const { a, b, d } = await people(tx);
      await as(tx, a);
      const pr = await project(tx, { title: "Казань", members: [b, d] });
      const stages = (await projectGet(tx, pr)).stages.map((s) => s.id);
      const t1 = (await create(tx, { title: "Афиша", assignees: [b] })).tasks[0];
      const t2 = (await create(tx, { title: "Баннер", assignees: [b], project_id: pr })).tasks[0];
      const t3 = (await create(tx, { title: "Готово сразу", assignees: [b], project_id: pr })).tasks[0];
      await as(tx, b);
      const [{ plan }] = await tx`select task_plan_get() as plan`;
      const col = (plan as { columns: { id: string }[] }).columns[0].id;
      // Порядок в колонке без переноса — статус не трогает.
      await tx`select task_plan_place(null, ${[t1.id]}::uuid[])`;
      expect(await status(tx, t1.id)).toBe("new");
      await as(tx, b);
      await tx`select task_plan_place(${col}, ${[t1.id]}::uuid[])`;
      expect(await status(tx, t1.id)).toBe("in_progress");
      // Доска проекта: из «Входящих» в рабочий этап.
      await as(tx, b);
      await tx`select task_set_stage(${t2.id}, ${stages[2]})`;
      expect(await status(tx, t2.id)).toBe("in_progress");
      // В «Готово» этап сам статус не ставит (завершает «Завершить»).
      await as(tx, b);
      await tx`select task_set_stage(${t3.id}, ${stages[stages.length - 1]})`;
      expect(await status(tx, t3.id)).toBe("new");
    });
  });

  test("вернули с проверки — снова во «Входящих» на доске проекта и в «Моём плане»", async () => {
    await scenario(async (tx) => {
      const { a, b } = await people(tx);
      await as(tx, a);
      const pr = await project(tx, { title: "Казань", members: [b] });
      const stages = (await projectGet(tx, pr)).stages.map((s) => s.id);
      const t = (await create(tx, { title: "Макет", assignees: [b], project_id: pr, requires_review: true })).tasks[0];
      await as(tx, b);
      const [{ plan }] = await tx`select task_plan_get() as plan`;
      const col = (plan as { columns: { id: string }[] }).columns[2].id;
      await tx`select task_plan_place(${col}, ${[t.id]}::uuid[])`;
      await tx`select task_set_status(${t.id}, 'complete')`;
      await tx`select task_set_stage(${t.id}, ${stages[stages.length - 1]})`;
      expect(await status(tx, t.id)).toBe("review");
      await as(tx, a);
      await tx`select task_set_status(${t.id}, 'return', 'Поправь шрифт')`;
      await asServer(tx);
      const [row] = await tx`select status, stage_id from tasks where id = ${t.id}`;
      expect(row.status).toBe("in_progress");
      expect(row.stage_id).toBe(stages[0]);
      const [item] = await tx`select column_id from task_plan_items where task_id = ${t.id} and user_id = ${b}`;
      expect(item.column_id).toBeNull();
      // Принятая и возобновлённая — тоже во «Входящие».
      await as(tx, b);
      await tx`select task_set_stage(${t.id}, ${stages[3]})`;
      await tx`select task_set_status(${t.id}, 'complete')`;
      await as(tx, a);
      await tx`select task_set_status(${t.id}, 'accept')`;
      await asServer(tx);
      expect((await tx`select stage_id from tasks where id = ${t.id}`)[0].stage_id).toBe(stages[stages.length - 1]);
      await as(tx, a);
      await tx`select task_set_status(${t.id}, 'return', 'Ещё правка')`;
      await asServer(tx);
      expect((await tx`select stage_id from tasks where id = ${t.id}`)[0].stage_id).toBe(stages[0]);
    });
  });

  test("соисполнитель узнаёт о сроке и возврате на доработку", async () => {
    await scenario(async (tx) => {
      const { a, b, c } = await people(tx);
      await as(tx, a);
      const r = await create(tx, {
        title: "Отчёт по залу",
        assignees: [b],
        coassignees: [c],
        requires_review: true,
        deadline: "2030-03-04T12:30:00Z",
      });
      const id = r.tasks[0].id;
      await asServer(tx);
      await tx`update tasks set created_at = '2030-03-01T00:00:00Z' where id = ${id}`;
      await tx`select task_tick(${new Date("2030-03-04T12:00:00Z")})`;
      await tx`select task_tick(${new Date("2030-03-04T13:00:00Z")})`;
      // Строка ленты по задаче одна: «скоро срок» её открыл, «просрочена» — затёрла (count 2).
      const [row] = await tx`select kind, count from notif_items where user_id = ${c} and group_key like 'task:%' and kind <> 'task.assigned'`;
      expect(row).toMatchObject({ kind: "task.overdue", count: 2 });
      await as(tx, b);
      await tx`select task_set_status(${id}, 'complete')`;
      await as(tx, a);
      await tx`select task_set_status(${id}, 'return', 'Добавь цифры')`;
      expect((await notifs(tx, c)).map((n) => n.kind)).toContain("task.returned");
    });
  });

  test("исполнитель записал результат — постановщику уведомление", async () => {
    await scenario(async (tx) => {
      const { a, b } = await people(tx);
      await as(tx, a);
      const t = (await create(tx, { title: "Сверка кассы", assignees: [b] })).tasks[0];
      await as(tx, b);
      await tx`select task_set_result(${t.id}, 'Расхождений нет')`;
      const n = await notifs(tx, a);
      expect(n.map((x) => x.kind)).toContain("task.result");
      // Пустой результат — без уведомления; после завершения — «Задача завершена».
      await as(tx, b);
      await tx`select task_set_result(${t.id}, '')`;
      expect((await notifs(tx, a)).filter((x) => x.kind === "task.result")).toHaveLength(1);
    });
  });

  test("регулярная: «Нужен результат», теги и напоминание постановщику", async () => {
    await scenario(async (tx) => {
      const { a, b } = await people(tx);
      await as(tx, a);
      const [{ tag }] = await tx`select task_tag_save(null, 'Отчёты', null) as tag`;
      const [{ id }] = await tx`select task_recurrence_save(null, ${{
        task: {
          title: "Недельный отчёт",
          assignees: [b],
          result_required: true,
          tags: [tag],
          deadline_days: 1,
          reminder: { before_minutes: 0 },
        },
        rule: { freq: "daily" },
      }}::jsonb) as id`;
      // Напоминание без срока не сохраняется.
      const [{ id2 }] = await tx`select task_recurrence_save(null, ${{
        task: { title: "Без срока", assignees: [b], reminder: { before_minutes: 60 } },
        rule: { freq: "daily" },
      }}::jsonb) as id2`;
      await asServer(tx);
      const [saved] = await tx`select task from task_recurrences where id = ${id2}`;
      expect(saved.task.reminder ?? null).toBeNull();
      await tx`update task_recurrences set next_run_at = '2031-01-01T00:00:00Z' where id = ${id2}`;
      await tx`update task_recurrences set next_run_at = '2030-03-04T05:00:00Z' where id = ${id}`;
      const [{ t }] = await tx`select task_tick('2030-03-04T05:00:30Z') as t`;
      expect(t.recurring).toBe(1);
      const [rec] = await tx`select last_task_id as task, active, last_error from task_recurrences where id = ${id}`;
      expect(rec).toMatchObject({ active: true, last_error: null });
      const [task] = await tx`select result_required, deadline from tasks where id = ${rec.task}`;
      expect(task.result_required).toBe(true);
      const tags = await tx`select tag_id from task_tag_links where task_id = ${rec.task}`;
      expect(tags.map((x: { tag_id: string }) => x.tag_id)).toEqual([tag]);
      const [rem] = await tx`select user_id, remind_at from task_reminders where task_id = ${rec.task}`;
      expect(rem.user_id).toBe(a);
      expect(new Date(rem.remind_at).getTime()).toBe(new Date(task.deadline).getTime());
    });
  });

  test("«Мой план»: возвращённая — с пометкой и комментарием", async () => {
    await scenario(async (tx) => {
      const { a, b } = await people(tx);
      await as(tx, a);
      const t = (await create(tx, { title: "Макет", assignees: [b], requires_review: true })).tasks[0];
      await as(tx, b);
      await tx`select task_set_status(${t.id}, 'complete')`;
      await as(tx, a);
      await tx`select task_set_status(${t.id}, 'return', 'Поправь шрифт')`;
      await as(tx, b);
      const [{ plan }] = await tx`select task_plan_get() as plan`;
      const card = (plan as { cards: { task: { id: string }; returned?: { comment: string } | null }[] }).cards.find(
        (x) => x.task.id === t.id,
      );
      expect(card?.returned?.comment).toBe("Поправь шрифт");
      // Взял в работу заново и сдал — пометки нет.
      await tx`select task_set_status(${t.id}, 'complete')`;
      const [{ plan: p2 }] = await tx`select task_plan_get() as plan`;
      const c2 = (p2 as { cards: { task: { id: string }; returned?: unknown }[] }).cards.find((x) => x.task.id === t.id);
      expect(c2?.returned ?? null).toBeNull();
    });
  });

  test("«Готово» копит все: «Мой план» — частями, проект и поручения — без срока давности", async () => {
    await scenario(async (tx) => {
      const { a, b } = await people(tx);
      await as(tx, a);
      const pr = await project(tx, { title: "Архив", members: [b] });
      for (let i = 0; i < 60; i++)
        await create(tx, { title: `Задача ${i}`, assignees: [b], project_id: pr });
      await asServer(tx);
      // Все завершены, давно — больше года назад, по минуте друг от друга.
      await tx`update tasks set status = 'done',
                 completed_at = '2024-01-01'::timestamptz + make_interval(mins => number::int)
               where project_id = ${pr}`;
      await as(tx, b);
      const [{ plan }] = await tx`select task_plan_get() as plan`;
      const done = (plan as { cards: { task: { status: string } }[] }).cards.filter(
        (c) => c.task.status === "done",
      );
      expect(done).toHaveLength(50);
      const [{ more }] = await tx`select task_plan_done(50, 100) as more`;
      expect(more.cards).toHaveLength(10);
      expect(more.has_more).toBe(false);
      const [{ first }] = await tx`select task_plan_done(0, 10) as first`;
      expect(first.has_more).toBe(true);
      // Канбан проекта и «Мои поручения» берут завершённые отдельным списком — все.
      expect(await list(tx, { project: pr, statuses: ["done"], limit: 100 })).toHaveLength(60);
      await as(tx, a);
      expect(await list(tx, { role: "assigned", statuses: ["done"], limit: 100 })).toHaveLength(60);
    });
  });
  // db/migrations/2026-12-18_zzzzzzzz_task_review_not_overdue.sql
  test("на проверке — не просрочена: сводка «отдельно каждому», фильтр, проект", async () => {
    await scenario(async (tx) => {
      const { a, b, c } = await people(tx);
      await as(tx, a);
      const pr = await project(tx, { title: "Проект", members: [b, c] });
      const r = await create(tx, {
        title: "Отчёт",
        assignees: [b, c],
        mode: "separate",
        project_id: pr,
        requires_review: true,
      });
      await asServer(tx);
      await tx`update tasks set deadline = now() - interval '1 day' where batch_id = ${r.batch_id}`;
      const [{ id: bTask }] =
        await tx`select t.id from tasks t join task_members m on m.task_id = t.id and m.role = 'assignee'
                  where t.batch_id = ${r.batch_id} and m.user_id = ${b}`;

      await as(tx, a);
      expect((await get(tx, r.tasks[0].number)).batch?.overdue).toBe(2);
      expect((await list(tx, { role: "assigned", deadline: "overdue" })).length).toBe(2);

      // Борис сдал на проверку — его задача больше не просрочена, Верина — да.
      await as(tx, b);
      await tx`select task_set_status(${bTask}, 'complete')`;
      expect(await status(tx, bTask)).toBe("review");

      await as(tx, a);
      expect((await get(tx, r.tasks[0].number)).batch?.overdue).toBe(1);
      const late = await list(tx, { role: "assigned", deadline: "overdue" });
      expect(late.map((t) => t.id)).not.toContain(bTask);
      expect(late.length).toBe(1);
      const [{ n }] = await tx`select (task_project_get(${pr}) ->> 'overdue_count')::int as n`;
      expect(n).toBe(1);
    });
  });
});
