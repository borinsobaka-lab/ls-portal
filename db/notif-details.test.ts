/**
 * Подробные уведомления о задачах (db/migrations/2026-12-16_notif_push_details.sql):
 * «Срочно» и проект в тексте, комментарий возврата, результат на проверке,
 * комментарии в обсуждении задачи — свой вид `task.comment` с пушем.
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

type Notif = { kind: string; title: string; body: string | null; url: string | null; feed: boolean };

describe.skipIf(!url)("подробные уведомления о задачах (база)", () => {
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
    return { a, b };
  }

  const create = async (tx: Tx, p: Record<string, unknown>) => {
    const [{ r }] = await tx`select task_create(${p}::jsonb) as r`;
    return (r as { tasks: { id: string; number: number }[] }).tasks[0];
  };
  const notifs = async (tx: Tx, user: string): Promise<Notif[]> => {
    await asServer(tx);
    return (await tx`select kind, title, body, url, feed from notif_items
                      where user_id = ${user} order by updated_at desc`) as Notif[];
  };

  test("поставили срочную задачу в проекте: «Срочно», номер, срок, проект", async () => {
    await scenario(async (tx) => {
      const { a, b } = await people(tx);
      await as(tx, a);
      const [{ pr }] = await tx`select task_project_save(null, ${{ title: "Открытие Казани", members: [b] }}::jsonb) as pr`;
      const t = await create(tx, {
        title: "Заказать вывеску",
        assignees: [b],
        urgent: true,
        project_id: pr,
        deadline: "2030-02-01T15:00:00Z",
      });
      const n = (await notifs(tx, b)).find((x) => x.kind === "task.assigned")!;
      expect(n.title).toBe("Срочно: вам поставили задачу");
      const lines = n.body!.split("\n");
      expect(lines[0]).toBe(`#${t.number} Заказать вывеску`);
      expect(lines[1]).toStartWith("Срок: ");
      expect(lines[1]).toEndWith(" · Проект: Открытие Казани");
      expect(n.url).toBe(`/tasks/${t.number}`);
    });
  });

  test("на проверке — результат, вернули — комментарий", async () => {
    await scenario(async (tx) => {
      const { a, b } = await people(tx);
      await as(tx, a);
      const t = await create(tx, { title: "Отчёт за ноябрь", assignees: [b], requires_review: true });
      await as(tx, b);
      await tx`select task_set_result(${t.id}, 'Отчёт в папке «Финансы»')`;
      await tx`select task_set_status(${t.id}, 'complete')`;
      const review = (await notifs(tx, a)).find((x) => x.kind === "task.review")!;
      expect(review.body).toBe(`#${t.number} Отчёт за ноябрь\nРезультат: Отчёт в папке «Финансы»`);

      await as(tx, a);
      await tx`select task_set_status(${t.id}, 'return', 'Добавь сравнение с октябрём')`;
      const returned = (await notifs(tx, b)).find((x) => x.kind === "task.returned")!;
      expect(returned.title).toBe("Задачу вернули на доработку");
      expect(returned.body).toBe(`#${t.number} Отчёт за ноябрь\nКомментарий: Добавь сравнение с октябрём`);
    });
  });

  test("комментарий в обсуждении задачи — task.comment с номером; «Уведомления: нет» глушит", async () => {
    await scenario(async (tx) => {
      const { a, b } = await people(tx);
      await as(tx, a);
      const t = await create(tx, { title: "Обсудить акцию", assignees: [b] });
      const [{ chat }] = await tx`select task_chat_open(${t.id}) as chat`;
      await tx`select chat_send(${chat}, null, 'Скидку делаем 15%')`;
      const n = (await notifs(tx, b)).find((x) => x.kind === "task.comment")!;
      expect(n.title).toBe(`Анна Постановщик · #${t.number} Обсудить акцию`);
      expect(n.body).toBe("Скидку делаем 15%");
      expect(n.url).toStartWith(`/chats/${chat}?m=`);
      expect(n.feed).toBe(false);
      // Пуш по умолчанию — да (в отличие от «Сообщений в группах»).
      const [{ push }] = await tx`select notif_default_push('task.comment') as push`;
      expect(push).toBe(true);

      await as(tx, b);
      await tx`select task_set_notify(${t.id}, 'none')`;
      await as(tx, a);
      await tx`select chat_send(${chat}, null, 'Ещё вопрос')`;
      const after = await notifs(tx, b);
      expect(after.filter((x) => x.kind === "task.comment")).toHaveLength(1);
      expect(after.find((x) => x.kind === "task.comment")!.body).toBe("Скидку делаем 15%");
    });
  });
});
