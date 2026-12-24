/**
 * Шаблоны задач для отделов и ролей
 * (db/migrations/2026-12-24_zzzzzzzzzzzzz_task_templates_audience.sql): право
 * роли, кому открыт, обязательные поля, люди шаблона сильнее «Кому можно»,
 * файлы без копий, теги при постановке.
 *
 *   bash db/test/build-schema.sh postgres://postgres@localhost:5432/base40_test
 *   TEST_SCHEMA_DATABASE_URL=postgres://postgres@localhost:5432/base40_test bun test db
 * Без переменной тесты пропускаются. Каждый сценарий откатывается.
 */
import { SQL } from "bun";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

const url = process.env.TEST_SCHEMA_DATABASE_URL;

type Tx = SQL;
type Json = Record<string, unknown>;
type Target = { type: "role" | "unit" | "user"; id: string };
class Rollback extends Error {}

describe.skipIf(!url)("шаблоны задач: доступ, обязательные поля, файлы (база)", () => {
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

  /** Ошибка запроса: «текст | detail»; null — прошло. */
  async function failure(tx: Tx, run: () => Promise<unknown>): Promise<string | null> {
    await tx`savepoint t`;
    try {
      await run();
      await tx`release savepoint t`;
      return null;
    } catch (e) {
      await tx`rollback to savepoint t`;
      return `${(e as Error).message} | ${(e as { detail?: string }).detail ?? ""}`;
    }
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
  const json = (v: unknown) => JSON.stringify(v);

  async function person(tx: Tx, name: string): Promise<string> {
    await tx`set local session_replication_role = replica`;
    const [{ id }] =
      await tx`insert into auth.users (email) values (${`u-${crypto.randomUUID()}@example.com`}) returning id`;
    await tx`set local session_replication_role = origin`;
    const [{ id: studio }] =
      await tx`with s as (select id from studios where name = 'Т Клуб'), n as (
        insert into studios (name, format) select 'Т Клуб', 'packages' where not exists (select 1 from s) returning id)
      select id from s union all select id from n`;
    await tx`insert into profiles (id, studio_id, full_name, email, phone) values (${id}, ${studio}, ${name}, 'x@example.com', '+7 900')
             on conflict (id) do update set full_name = excluded.full_name, phone = excluded.phone`;
    await tx`insert into portal_users (user_id) values (${id}) on conflict do nothing`;
    return id as string;
  }

  async function role(tx: Tx, name: string): Promise<string> {
    const [{ id }] = await tx`insert into access_roles (name) values (${name}) returning id`;
    await tx`insert into access_role_permissions (role_id, perm_key) values (${id}, 'preview.chats')`;
    return id as string;
  }
  const give = (tx: Tx, roleId: string, userId: string) =>
    tx`insert into access_assignments (role_id, subject_type, user_id, scope_type) values (${roleId}, 'user', ${userId}, 'all')`;
  const flush = (tx: Tx) => tx`select access_flush()`;

  type Tpl = {
    id: string;
    name: string;
    available: boolean;
    can_edit: boolean;
    targets: Target[];
    required: string[];
    description: string | null;
    created_by: string | null;
    updated_by: string | null;
    task: Json;
  };

  /** Ведущая шаблонов, двое в отделе продаж (один — в филиале ниже), бухгалтер с ролью и посторонний. */
  async function world(tx: Tx) {
    const lead = await person(tx, "Ольга Ведущая");
    const seller = await person(tx, "Пётр Продавец");
    const deep = await person(tx, "Инна Филиал");
    const acc = await person(tx, "Света Бухгалтер");
    const other = await person(tx, "Глеб Посторонний");
    const staff = await role(tx, "Т Сотрудник");
    const editors = await role(tx, "Т Ведущие шаблонов");
    const books = await role(tx, "Т Бухгалтерия");
    await tx`insert into access_role_permissions (role_id, perm_key) values (${editors}, 'tasks.templates')`;
    const [{ id: sales }] =
      await tx`insert into org_units (name) values ('Т Продажи') returning id`;
    const [{ id: branch }] =
      await tx`insert into org_units (name, parent_id) values ('Т Филиал', ${sales}) returning id`;
    await tx`insert into org_unit_members (unit_id, user_id) values (${sales}, ${seller}), (${branch}, ${deep})`;
    for (const u of [lead, seller, deep, acc, other]) await give(tx, staff, u);
    await give(tx, editors, lead);
    await give(tx, books, acc);
    await flush(tx);
    return { lead, seller, deep, acc, other, staff, editors, books, sales, branch };
  }
  const save = async (tx: Tx, p: Json, id: string | null = null) => {
    const [{ r }] =
      await tx`select task_template_save(${id}::uuid, ${json({ name: "Шаблон", task: { title: "Дело" }, ...p })}::text::jsonb) as r`;
    return r as string;
  };
  const list = async (tx: Tx, user: string) => {
    await as(tx, user);
    const [{ l }] = await tx`select task_templates_list() as l`;
    return l as Tpl[];
  };
  const create = async (tx: Tx, p: Json) => {
    const [{ r }] =
      await tx`select task_create(${json({ title: "Дело", ...p })}::text::jsonb) as r`;
    return (r as { tasks: { id: string }[] }).tasks[0].id;
  };

  test("без права — только личные; с правом — всем и выбранным", async () => {
    await scenario(async (tx) => {
      const w = await world(tx);
      await as(tx, w.seller);
      await save(tx, { name: "Мой" });
      for (const scope of ["shared", "custom"])
        expect(
          await failure(tx, () => save(tx, { scope, targets: [{ type: "user", id: w.acc }] })),
        ).toContain("template_forbidden");
      expect(await failure(tx, () => tx`select task_template_people()`)).toContain(
        "template_forbidden",
      );

      await as(tx, w.lead);
      await save(tx, {
        name: "Общий",
        scope: "shared",
        description: "Для **всех**",
        required: ["deadline", "чужое"],
      });
      expect(await failure(tx, () => save(tx, { scope: "custom", targets: [] }))).toContain(
        "template_targets_required",
      );
      const names = (l: Tpl[]) => l.map((t) => t.name);
      expect(names(await list(tx, w.other))).toEqual(["Общий"]);
      expect(names(await list(tx, w.seller))).toEqual(["Мой", "Общий"]);
      const [t] = await list(tx, w.other);
      expect([t.description, t.required, t.can_edit, t.available]).toEqual([
        "Для **всех**",
        ["deadline"],
        false,
        true,
      ]);
    });
  });

  test("кто последним менял — тот, кто сохранил; автор прежний", async () => {
    await scenario(async (tx) => {
      const w = await world(tx);
      await give(tx, w.editors, w.acc);
      await flush(tx);
      await as(tx, w.lead);
      const id = await save(tx, { scope: "shared" });
      const who = async () => {
        const [t] = await list(tx, w.other);
        return [t.created_by, t.updated_by];
      };
      expect(await who()).toEqual([w.lead, w.lead]);
      await as(tx, w.acc);
      await save(tx, { scope: "shared", name: "Новое имя" }, id);
      expect(await who()).toEqual([w.lead, w.acc]);
    });
  });

  test("выбранным: отдел с нижними, роль, сотрудник; остальным не виден", async () => {
    await scenario(async (tx) => {
      const w = await world(tx);
      await as(tx, w.lead);
      const id = await save(tx, {
        scope: "custom",
        targets: [
          { type: "unit", id: w.sales },
          { type: "role", id: w.books },
        ],
      });
      for (const u of [w.seller, w.deep, w.acc])
        expect((await list(tx, u)).map((t) => t.id)).toEqual([id]);
      expect(await list(tx, w.other)).toEqual([]);
      await as(tx, w.other);
      expect(await failure(tx, () => create(tx, { template_id: id }))).toContain(
        "template_unavailable",
      );

      // Люди для итога — те же, кому шаблон откроется.
      await as(tx, w.lead);
      const [{ p }] = await tx`select task_template_people() as p`;
      const row = (u: string) => p.find((x: { user_id: string }) => x.user_id === u);
      expect(row(w.deep).units).toEqual([{ unit_id: w.branch }]);
      expect(row(w.acc).roles.map((r: { role_id: string }) => r.role_id)).toContain(w.books);

      // Сняли отдел, добавили человека.
      await save(tx, { scope: "custom", targets: [{ type: "user", id: w.other }] }, id);
      expect(await list(tx, w.seller)).toEqual([]);
      expect((await list(tx, w.other)).length).toBe(1);
      // Перешёл в отдел — шаблон отдела открылся сам.
      await as(tx, w.lead);
      await save(tx, { scope: "custom", targets: [{ type: "unit", id: w.branch }] }, id);
      await asServer(tx);
      await tx`insert into org_unit_members (unit_id, user_id) values (${w.branch}, ${w.acc})`;
      await flush(tx);
      expect((await list(tx, w.acc)).length).toBe(1);

      // Другой ведущий видит чужой выборочный — править, но не «для него».
      await asServer(tx);
      await give(tx, w.editors, w.other);
      await flush(tx);
      const [t] = await list(tx, w.other);
      expect([t.available, t.can_edit]).toEqual([false, true]);
    });
  });

  test("обязательные поля: без них задача не ставится", async () => {
    await scenario(async (tx) => {
      const w = await world(tx);
      await as(tx, w.lead);
      const required = [
        "assignee",
        "head",
        "deadline",
        "description",
        "checklists",
        "files",
        "tags",
        "project",
      ];
      const id = await save(tx, { scope: "shared", required });
      await as(tx, w.seller);
      const empty = await failure(tx, () =>
        create(tx, { template_id: id, checklists: [{ title: "Пусто", items: [{ text: " " }] }] }),
      );
      expect(empty).toContain("template_required");
      expect(empty?.split(" | ")[1].split(",").sort()).toEqual([...required].sort());

      await as(tx, w.lead);
      await save(tx, { scope: "shared", required: ["head", "description"] }, id);
      await as(tx, w.seller);
      expect(await failure(tx, () => create(tx, { template_id: id, head: w.acc }))).toContain(
        "| description",
      );
      await create(tx, { template_id: id, head: w.acc, has_images: true });
      // Без шаблона обязательных полей нет.
      await create(tx, {});
    });
  });

  test("люди общего шаблона доступны и тем, кому нельзя ставить им задачи; другие — нет", async () => {
    await scenario(async (tx) => {
      const w = await world(tx);
      // Рядовым сотрудникам — задачи только отделу продаж.
      await tx`insert into access_reach_modes (role_id, kind, mode) values (${w.staff}, 'task', 'list')`;
      await tx`insert into access_reach_targets (role_id, kind, target_unit_id) values (${w.staff}, 'task', ${w.sales})`;
      await tx`select access_reach_compile(array(select user_id from portal_users))`;
      const task = { title: "Оплатить счёт", assignees: [w.acc] };

      // Ведущей бухгалтер тоже недоступен — открыть его всем она не может.
      await as(tx, w.lead);
      expect(await failure(tx, () => save(tx, { scope: "shared", task }))).toContain("reach_task");
      const own = await save(tx, { task });
      expect(await failure(tx, () => save(tx, { scope: "shared", task }, own))).toContain(
        "reach_task",
      );
      expect(await failure(tx, () => create(tx, { ...task, template_id: own }))).toContain(
        "reach_task",
      );

      await asServer(tx);
      await tx`insert into access_reach_modes (role_id, kind, mode) values (${w.editors}, 'task', 'all')`;
      await tx`select access_reach_compile(array(select user_id from portal_users))`;
      await as(tx, w.lead);
      const id = await save(tx, { scope: "shared", task }, own);

      await as(tx, w.seller);
      expect(await failure(tx, () => create(tx, task))).toContain("reach_task");
      const made = await create(tx, { ...task, template_id: id });
      await asServer(tx);
      const rows =
        await tx`select role from task_members where task_id = ${made} and user_id = ${w.acc}`;
      expect(rows.map((r: { role: string }) => r.role)).toEqual(["assignee"]);
    });
  });

  test("файл шаблона: читают те, кому открыт; задача берёт его без копии; стирается последним", async () => {
    await scenario(async (tx) => {
      const w = await world(tx);
      const path = `new/${w.lead}/blank.pdf`;
      const files = [{ path, name: "Бланк.pdf", mime: "application/pdf", size: 10 }];
      const can = async (u: string) => {
        await as(tx, u);
        return (await tx`select task_file_allowed(${path}, false) as ok`)[0].ok as boolean;
      };
      await as(tx, w.seller);
      expect(await failure(tx, () => save(tx, { task: { title: "x", files } }))).toContain(
        "task_bad_file",
      );
      await as(tx, w.lead);
      const id = await save(tx, {
        scope: "custom",
        targets: [{ type: "unit", id: w.sales }],
        task: { title: "Дело", files },
      });
      expect([await can(w.seller), await can(w.other)]).toEqual([true, false]);
      await as(tx, w.seller);
      const task = await create(tx, { template_id: id, files, assignees: [w.other] });
      expect(await can(w.other)).toBe(true);
      await as(tx, w.other);
      expect(
        await failure(tx, () =>
          create(tx, { files: [{ ...files[0], path: `new/${w.acc}/x.pdf` }] }),
        ),
      ).toContain("task_bad_file");

      const held = async () => {
        await asServer(tx);
        return (await tx`select storage_file_referenced('task-files', ${path}) as ok`)[0]
          .ok as boolean;
      };
      await as(tx, w.lead);
      await tx`select task_template_delete(${id})`;
      await asServer(tx);
      expect((await tx`select 1 from storage_purge_queue where name = ${path}`).length).toBe(1);
      expect(await held()).toBe(true);
      await tx`delete from tasks where id = ${task}`;
      expect(await held()).toBe(false);
    });
  });

  test("картинка шаблона: своя, видна тем, кому он открыт; заменили или удалили — стирается", async () => {
    await scenario(async (tx) => {
      const w = await world(tx);
      const pic = async (u: string) => {
        const path = `new/${u}/template-${crypto.randomUUID()}.webp`;
        await asServer(tx);
        await tx`insert into storage.objects (bucket_id, name) values ('task-files', ${path})`;
        return path;
      };
      const [a, b, foreign] = [await pic(w.lead), await pic(w.lead), await pic(w.other)];
      const base = { scope: "custom", targets: [{ type: "unit", id: w.sales }] };
      await as(tx, w.lead);
      const id = await save(tx, { ...base, image: a });
      const image = async () => {
        await as(tx, w.lead);
        const list = (await tx`select task_templates_list() as l`)[0].l as {
          id: string;
          image: string | null;
        }[];
        return list.find((t) => t.id === id)?.image;
      };
      expect(await image()).toBe(a);
      const can = async (u: string) => {
        await as(tx, u);
        return (await tx`select task_file_allowed(${a}, false) as ok`)[0].ok as boolean;
      };
      expect([await can(w.seller), await can(w.other)]).toEqual([true, false]);

      // Чужая папка, несуществующий файл — нельзя.
      await as(tx, w.lead);
      for (const image of [foreign, `new/${w.lead}/template-${crypto.randomUUID()}.webp`])
        expect(await failure(tx, () => save(tx, { ...base, image }, id))).toContain(
          "task_bad_file",
        );

      const purged = async (path: string) => {
        await asServer(tx);
        return (await tx`select 1 from storage_purge_queue where name = ${path}`).length;
      };
      // Старая вкладка картинку не присылает — остаётся прежняя.
      await as(tx, w.lead);
      await save(tx, base, id);
      expect(await image()).toBe(a);
      expect(await purged(a)).toBe(0);
      await as(tx, w.lead);
      await save(tx, { ...base, image: b }, id);
      expect([await purged(a), await purged(b)]).toEqual([1, 0]);
      expect((await tx`select storage_file_referenced('task-files', ${b}) as ok`)[0].ok).toBe(true);
      await as(tx, w.lead);
      await tx`select task_template_delete(${id})`;
      expect(await purged(b)).toBe(1);
    });
  });

  test("теги ставятся вместе с задачей", async () => {
    await scenario(async (tx) => {
      const w = await world(tx);
      await as(tx, w.lead);
      const [{ g }] = await tx`select task_tag_save(null, 'счета', null) as g`;
      const tag = typeof g === "string" ? g : g.id;
      const task = await create(tx, { tags: [tag, crypto.randomUUID()] });
      await asServer(tx);
      expect((await tx`select tag_id from task_tag_links where task_id = ${task}`).length).toBe(1);
    });
  });
});
