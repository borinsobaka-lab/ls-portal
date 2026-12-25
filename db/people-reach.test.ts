/**
 * Тесты «Кому можно» и своих списков людей
 * (db/migrations/2026-12-24_zzzzzzz_people_reach.sql, …_zzzzzzzz_people_lists.sql):
 * кого человек видит, кому пишет, ставит задачи, зовёт на встречи — из ролей
 * и личных запретов; проверки в чатах, задачах, проектах, календаре и
 * справочнике.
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
type Kind = "see" | "message" | "task" | "meet";
class Rollback extends Error {}

describe.skipIf(!url)("кому можно: роли, личные запреты, списки (база)", () => {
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
    const [{ id: studio }] = await tx`with s as (select id from studios where name = 'Т Клуб'), n as (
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

  /** Настроить «кому можно» роли — как суперадминистратор из редактора роли. */
  async function reach(tx: Tx, sa: string, roleId: string, r: Partial<Record<Kind, { mode: string | null; targets?: Target[] }>>) {
    await as(tx, sa);
    const [{ name }] = await tx`select name from access_roles_list() where id = ${roleId}`;
    await tx`select access_role_save(${json({ id: roleId, name, permissions: [{ perm_key: "preview.chats" }], reach: r })}::text::jsonb)`;
    await asServer(tx);
  }

  async function world(tx: Tx) {
    const [sa, max, anna, boss, seller, sellerDeep] = [
      await person(tx, "Супер"),
      await person(tx, "Максим"),
      await person(tx, "Анна"),
      await person(tx, "Гендиректор"),
      await person(tx, "Продавец"),
      await person(tx, "Продавец филиала"),
    ];
    const [{ id: superRole }] = await tx`select id from access_roles where system_key = 'superadmin'`;
    const admins = await role(tx, "Т Администраторы");
    const hq = await role(tx, "Т УК");
    const [{ id: sales }] = await tx`insert into org_units (name) values ('Т Отдел продаж') returning id`;
    const [{ id: branch }] = await tx`insert into org_units (name, parent_id) values ('Т Филиал', ${sales}) returning id`;
    await tx`insert into org_unit_members (unit_id, user_id) values (${sales}, ${seller}), (${branch}, ${sellerDeep})`;
    await give(tx, superRole, sa);
    for (const u of [max, anna, seller, sellerDeep]) await give(tx, admins, u);
    await give(tx, hq, boss);
    await flush(tx);
    return { sa, max, anna, boss, seller, sellerDeep, admins, hq, sales, branch };
  }

  const blocked = async (tx: Tx, viewer: string, kind: string, users: string[]) => {
    const [{ r }] = await tx`select array_to_json(access_reach_blocked(${viewer}, ${kind}, ${`{${users.join(",")}}`}::uuid[])) as r`;
    return new Set(r as string[]);
  };
  const create = (tx: Tx, p: Json) =>
    tx`select task_create(${json(p)}::text::jsonb) as r`.then((x) => (x[0].r as { tasks: { id: string }[] }).tasks[0].id);
  const arr = (ids: string[]) => `{${ids.join(",")}}`;

  test("не задано — как раньше; роль, подразделение с нижними, сотрудник; «выбранные» без строк — никого", async () => {
    await scenario(async (tx) => {
      const w = await world(tx);
      const all = [w.anna, w.boss, w.seller, w.sellerDeep, w.sa];
      expect((await blocked(tx, w.max, "task", all)).size).toBe(0);

      await reach(tx, w.sa, w.admins, { task: { mode: "list", targets: [{ type: "unit", id: w.sales }] } });
      expect(await blocked(tx, w.max, "task", all)).toEqual(new Set([w.anna, w.boss, w.sa]));
      expect((await blocked(tx, w.max, "message", all)).size).toBe(0);

      await reach(tx, w.sa, w.admins, {
        task: { mode: "list", targets: [{ type: "role", id: w.hq }, { type: "user", id: w.sellerDeep }] },
      });
      expect(await blocked(tx, w.max, "task", all)).toEqual(new Set([w.anna, w.seller, w.sa]));

      await reach(tx, w.sa, w.admins, { task: { mode: "list", targets: [] } });
      expect(await blocked(tx, w.max, "task", [...all, w.max])).toEqual(new Set(all));

      // Без поля reach правка роли настройку не трогает; «не задано» — снимает.
      await as(tx, w.sa);
      await tx`select access_role_save(${json({ id: w.admins, name: "Т Администраторы", permissions: [{ perm_key: "preview.chats" }] })}::text::jsonb)`;
      const [{ r }] = await tx`select access_role_reach_get(${w.admins}) as r`;
      expect(r.task).toEqual({ mode: "list", targets: [] });
      await asServer(tx);
      await reach(tx, w.sa, w.admins, { task: { mode: null } });
      expect((await blocked(tx, w.max, "task", all)).size).toBe(0);
    });
  });

  test("роли складываются, личный запрет сильнее, суперадминистратор — без ограничений", async () => {
    await scenario(async (tx) => {
      const w = await world(tx);
      const extra = await role(tx, "Т Добавка");
      await reach(tx, w.sa, w.admins, { meet: { mode: "list", targets: [{ type: "unit", id: w.sales }] } });
      await reach(tx, w.sa, extra, { meet: { mode: "list", targets: [{ type: "user", id: w.boss }] } });
      expect(await blocked(tx, w.max, "meet", [w.boss, w.seller, w.anna])).toEqual(new Set([w.boss, w.anna]));
      await give(tx, extra, w.max);
      await flush(tx);
      expect(await blocked(tx, w.max, "meet", [w.boss, w.seller, w.anna])).toEqual(new Set([w.anna]));

      // Запрет: конкретный человек и целое подразделение.
      await as(tx, w.sa);
      await tx`select access_user_reach_save(${w.max}, ${json({ meet: [{ type: "user", id: w.seller }] })}::text::jsonb)`;
      const [{ r }] = await tx`select access_user_reach_get(${w.max}) as r`;
      expect(r.deny.meet).toEqual([{ type: "user", id: w.seller }]);
      expect(r.deny.task).toEqual([]);
      expect(r.result.meet).toEqual({ limited: true, count: 2 });
      expect(r.result.task.limited).toBe(false);
      const [{ p }] = await tx`select array_to_json(access_user_reach_people(${w.max}, 'meet')) as p`;
      expect(new Set(p)).toEqual(new Set([w.boss, w.sellerDeep]));
      await asServer(tx);
      expect(await blocked(tx, w.max, "meet", [w.boss, w.seller, w.sellerDeep])).toEqual(new Set([w.seller]));
      expect((await blocked(tx, w.anna, "meet", [w.seller])).size).toBe(0);
      await as(tx, w.sa);
      await tx`select access_user_reach_save(${w.max}, ${json({ meet: [{ type: "unit", id: w.sales }] })}::text::jsonb)`;
      await asServer(tx);
      expect(await blocked(tx, w.max, "meet", [w.boss, w.seller, w.sellerDeep])).toEqual(new Set([w.seller, w.sellerDeep]));

      // Обычному человеку чужие запреты и роли не открыты.
      await as(tx, w.anna);
      expect(await failure(tx, () => tx`select access_user_reach_save(${w.max}, '{}'::jsonb)`)).toContain("access_forbidden");
      expect(await failure(tx, () => tx`select access_user_reach_get(${w.max})`)).toContain("access_forbidden");
      expect(await failure(tx, () => tx`select access_role_reach_get(${w.admins})`)).toContain("access_forbidden");
      await asServer(tx);

      // Суперадминистратору запреты и правила ролей не действуют.
      await give(tx, w.admins, w.sa);
      await tx`insert into access_reach_targets (user_id, kind, target_user_id) values (${w.sa}, 'meet', ${w.anna})`;
      await tx`select access_reach_compile(${arr([w.sa])}::uuid[])`;
      expect((await blocked(tx, w.sa, "meet", [w.anna, w.boss])).size).toBe(0);
    });
  });

  test("смена подразделения, роли и удаление цели пересчитываются сразу", async () => {
    await scenario(async (tx) => {
      const w = await world(tx);
      await reach(tx, w.sa, w.admins, {
        task: { mode: "list", targets: [{ type: "unit", id: w.sales }, { type: "role", id: w.hq }] },
      });
      await tx`insert into org_unit_members (unit_id, user_id) values (${w.branch}, ${w.anna})`;
      await flush(tx);
      expect((await blocked(tx, w.max, "task", [w.anna])).size).toBe(0);
      await tx`delete from org_unit_members where user_id = ${w.anna}`;
      await tx`delete from access_assignments where role_id = ${w.hq}`;
      await flush(tx);
      expect(await blocked(tx, w.max, "task", [w.anna, w.boss])).toEqual(new Set([w.anna, w.boss]));
      // Филиал вынесли из отдела — его люди больше не в отделе.
      await tx`update org_units set parent_id = null where id = ${w.branch}`;
      await flush(tx);
      expect(await blocked(tx, w.max, "task", [w.seller, w.sellerDeep])).toEqual(new Set([w.sellerDeep]));
      // Удалили подразделение — роль не открывает всех.
      await tx`delete from org_unit_members where unit_id = ${w.sales}`;
      await tx`delete from org_units where id = ${w.sales}`;
      await flush(tx);
      expect(await blocked(tx, w.max, "task", [w.seller, w.anna])).toEqual(new Set([w.seller, w.anna]));
    });
  });

  test("личная переписка: первым нельзя, ответить можно, с личным запретом — нет; звонок — только кому можно", async () => {
    await scenario(async (tx) => {
      const w = await world(tx);
      await reach(tx, w.sa, w.admins, { message: { mode: "list", targets: [{ type: "unit", id: w.sales }] } });
      await as(tx, w.max);
      const no = await failure(tx, () => tx`select chat_open_direct(${w.boss})`);
      expect(no).toContain("reach_message");
      expect(await failure(tx, () => tx`select chat_open_direct(${w.seller})`)).toBeNull();

      await as(tx, w.boss);
      const [{ c }] = await tx`select chat_open_direct(${w.max}) as c`;
      const send = () => tx`select chat_send(${c}, '[]'::jsonb, 'Привет')`;
      // Чат есть, но собеседник ещё ничего не написал.
      await as(tx, w.max);
      expect(await failure(tx, () => tx`select chat_open_direct(${w.boss})`)).toBeNull();
      expect(await failure(tx, send)).toContain("chat_peer_closed");
      expect((await tx`select chat_direct_state(${c}) as s`)[0].s).toEqual({ post: false, call: false });
      expect(
        await failure(tx, () => tx`select chat_schedule(${c}, '[]'::jsonb, 'Позже', now() + interval '1 hour')`),
      ).toContain("chat_peer_closed");

      await as(tx, w.boss);
      await send();
      await as(tx, w.max);
      expect(await failure(tx, send)).toBeNull();
      expect((await tx`select chat_direct_state(${c}) as s`)[0].s).toEqual({ post: true, call: false });
      expect(await failure(tx, () => tx`select chat_call_start(${c})`)).toContain("reach_message");
      // Собеседник позвонил — подключиться можно.
      await as(tx, w.boss);
      await tx`select chat_call_start(${c})`;
      await as(tx, w.max);
      expect(await failure(tx, () => tx`select chat_call_start(${c})`)).toBeNull();

      await as(tx, w.sa);
      await tx`select access_user_reach_save(${w.max}, ${json({ message: [{ type: "user", id: w.boss }] })}::text::jsonb)`;
      await as(tx, w.max);
      expect(await failure(tx, send)).toContain("chat_peer_closed");
      expect((await tx`select chat_direct_state(${c}) as s`)[0].s.post).toBe(false);
    });
  });

  test("группы: собрать и добавить — только кого можно; прежние участники не мешают", async () => {
    await scenario(async (tx) => {
      const w = await world(tx);
      await reach(tx, w.sa, w.admins, { message: { mode: "list", targets: [{ type: "unit", id: w.sales }] } });
      await as(tx, w.max);
      const bad = await failure(tx, () => tx`select chat_create_ex(${json({ title: "Г", members: [w.seller, w.boss] })}::text::jsonb)`);
      expect(bad).toContain("reach_message");
      expect(bad).toContain("Гендиректор");
      const [{ c }] = await tx`select chat_create_ex(${json({ title: "Г", members: [w.seller] })}::text::jsonb) as c`;
      expect(await failure(tx, () => tx`select chat_members_add(${c}, ${arr([w.boss])}::uuid[])`)).toContain("reach_message");
      // Админом сделали человека, которому гендиректора добавлять можно.
      await asServer(tx);
      await tx`insert into chat_members (chat_id, user_id, role) values (${c}, ${w.boss}, 'admin')`;
      await as(tx, w.boss);
      await tx`select chat_members_add(${c}, ${arr([w.anna])}::uuid[])`;
      await as(tx, w.max);
      expect(await failure(tx, () => tx`select chat_members_add(${c}, ${arr([w.boss, w.sellerDeep])}::uuid[])`)).toBeNull();
      // Писать в общей группе можно независимо от правил.
      expect(await failure(tx, () => tx`select chat_send(${c}, '[]'::jsonb, 'Всем привет')`)).toBeNull();
    });
  });

  test("задачи: исполнители, чек-листы, наблюдатели, делегирование; прежние участники остаются", async () => {
    await scenario(async (tx) => {
      const w = await world(tx);
      await reach(tx, w.sa, w.admins, {
        task: { mode: "list", targets: [{ type: "unit", id: w.sales }] },
        message: { mode: "list", targets: [{ type: "user", id: w.anna }] },
      });
      await as(tx, w.max);
      expect(await failure(tx, () => create(tx, { title: "Т", assignees: [w.boss] }))).toContain("reach_task");
      expect(await failure(tx, () => create(tx, { title: "Т", assignees: [w.seller], coassignees: [w.anna] }))).toContain("reach_task");
      expect(
        await failure(tx, () =>
          create(tx, { title: "Т", assignees: [w.seller], checklists: [{ title: "Ч", items: [{ text: "п", assignee_id: w.boss }] }] }),
        ),
      ).toContain("reach_task");
      // Наблюдатель — и тот, кому можно писать.
      expect(await failure(tx, () => create(tx, { title: "Т", assignees: [w.seller], watchers: [w.boss] }))).toContain("reach_task");
      const id = await create(tx, { title: "Т", assignees: [w.max], coassignees: [w.seller], watchers: [w.anna] });

      // Гендиректор уже в задаче — правка состава его не выгоняет.
      await asServer(tx);
      await tx`insert into task_members (task_id, user_id, role) values (${id}, ${w.boss}, 'coassignee')`;
      await as(tx, w.max);
      expect(
        await failure(tx, () => tx`select task_set_members(${id}, ${w.max}, ${arr([w.boss, w.sellerDeep])}::uuid[], ${arr([w.anna])}::uuid[])`),
      ).toBeNull();
      expect(
        await failure(tx, () => tx`select task_set_members(${id}, ${w.anna}, ${arr([w.boss])}::uuid[], '{}'::uuid[])`),
      ).toContain("reach_task");
      expect(await failure(tx, () => tx`select task_delegate(${id}, ${w.anna})`)).toContain("reach_task");
      expect(await failure(tx, () => tx`select task_delegate(${id}, ${w.seller})`)).toBeNull();
      // Ставить себе можно всегда.
      expect(await failure(tx, () => create(tx, { title: "Себе", assignees: [w.max] }))).toBeNull();

      // Личный запрет ставить задачи — и наблюдателем нельзя, хотя писать можно.
      await as(tx, w.sa);
      await tx`select access_user_reach_save(${w.max}, ${json({ task: [{ type: "user", id: w.anna }] })}::text::jsonb)`;
      await as(tx, w.max);
      expect(await failure(tx, () => create(tx, { title: "Т", assignees: [w.max], watchers: [w.anna] }))).toContain("reach_task");
    });
  });

  test("проекты и встречи", async () => {
    await scenario(async (tx) => {
      const w = await world(tx);
      await reach(tx, w.sa, w.admins, {
        task: { mode: "list", targets: [{ type: "unit", id: w.sales }] },
        message: { mode: "list", targets: [{ type: "unit", id: w.sales }] },
        meet: { mode: "list", targets: [{ type: "unit", id: w.sales }] },
      });
      await as(tx, w.max);
      expect(await failure(tx, () => tx`select task_project_save(null, ${json({ title: "П", members: [w.boss] })}::text::jsonb)`)).toContain("reach_task");
      const [{ p }] = await tx`select task_project_save(null, ${json({ title: "П", members: [w.seller] })}::text::jsonb) as p`;
      expect(await failure(tx, () => tx`select task_project_members_add(${p}, ${arr([w.boss])}::uuid[])`)).toContain("reach_task");
      expect(await failure(tx, () => tx`select task_project_members_add(${p}, ${arr([w.sellerDeep])}::uuid[])`)).toBeNull();

      const ev = (attendees: string[]) =>
        json({ title: "Встреча", starts_at: "2030-01-10T10:00:00Z", ends_at: "2030-01-10T11:00:00Z", tz: "Europe/Moscow", attendees });
      const bad = await failure(tx, () => tx`select cal_event_save(null, ${ev([w.seller, w.boss])}::text::jsonb)`);
      expect(bad).toContain("reach_meet");
      expect(bad).toContain("Гендиректор");
      const [{ e }] = await tx`select cal_event_save(null, ${ev([w.seller])}::text::jsonb) as e`;
      await asServer(tx);
      await tx`insert into cal_attendees (event_id, user_id) values (${e}, ${w.boss})`;
      await as(tx, w.max);
      expect(await failure(tx, () => tx`select cal_event_save(${e}, ${ev([w.seller, w.boss, w.sellerDeep])}::text::jsonb)`)).toBeNull();
    });
  });

  test("кого не видно — только имя и аватарка", async () => {
    await scenario(async (tx) => {
      const w = await world(tx);
      const [{ id: hqUnit }] = await tx`insert into org_units (name) values ('Т Дирекция') returning id`;
      await tx`insert into org_unit_members (unit_id, user_id, member_role) values (${hqUnit}, ${w.boss}, 'head')`;
      await flush(tx);
      await reach(tx, w.sa, w.admins, { see: { mode: "list", targets: [{ type: "unit", id: w.sales }] } });

      await as(tx, w.max);
      const rows = (await tx`select * from company_people()`) as Json[];
      const boss = rows.find((r) => r.user_id === w.boss)!;
      expect(boss).toMatchObject({ full_name: "Гендиректор", visible: false, email: null, phone: null, position_name: null, units: [], can_message: true });
      expect(rows.find((r) => r.user_id === w.seller)).toMatchObject({ visible: true, phone: "+7 900" });
      const [{ c }] = await tx`select person_card(${w.boss}) as c`;
      expect(c).toMatchObject({ limited: true, full_name: "Гендиректор", email: null, phone: null, units: [], can_message: true });
      expect((await tx`select person_card(${w.seller}) as c`)[0].c).toMatchObject({ limited: false, phone: "+7 900" });
      expect((await tx`select person_card(${w.max}) as c`)[0].c.limited).toBe(false);
      const units = (await tx`select name, members from company_structure()`) as { name: string; members: unknown[] }[];
      expect(units.find((u) => u.name === "Т Дирекция")!.members).toEqual([]);
      expect(units.find((u) => u.name === "Т Отдел продаж")!.members).toHaveLength(1);
      const [{ g }] = await tx`select people_birthday_get(${w.boss}) as g`;
      expect(g?.day ?? null).toBeNull();

      // Тот, у кого не задано, видит всё.
      await as(tx, w.boss);
      expect((await tx`select person_card(${w.max}) as c`)[0].c.limited).toBe(false);
    });
  });

  test("контакты скрытых не прочитать напрямую из profiles", async () => {
    await scenario(async (tx) => {
      const w = await world(tx);
      const [{ id: s }] = await tx`select id from studios where name = 'Т Клуб'`;
      for (const u of [w.max, w.anna, w.boss]) {
        await tx`insert into user_roles (user_id, studio_id, role) values (${u}, ${s}, 'admin'::app_role)`;
      }
      // Пересчёт прав снимет роли, выданные в обход: меняем только «кому можно».
      await tx`insert into access_reach_modes (role_id, kind, mode) values (${w.admins}, 'see', 'list')`;
      await tx`insert into access_reach_targets (role_id, kind, target_user_id) values (${w.admins}, 'see', ${w.anna})`;
      await tx`select access_reach_compile(${arr([w.max])}::uuid[])`;
      await as(tx, w.max);
      const ids = (await tx`select id from profiles`).map((r: Json) => r.id);
      expect(new Set(ids)).toEqual(new Set([w.max, w.anna]));
    });
  });

  test("роли для выбора людей: видимые люди, без личных и пустых ролей", async () => {
    await scenario(async (tx) => {
      const w = await world(tx);
      await role(tx, "Т Пустая");
      const [{ id: own }] = await tx`insert into access_roles (name, personal_user_id) values ('Т Личная', ${w.anna}) returning id`;
      await give(tx, own as string, w.anna);
      await flush(tx);
      await tx`update access_roles set color = case when name = 'Т Администраторы' then '#2563eb' end where name like 'Т %'`;
      const get = async () => {
        const rows = await tx`select name, array_to_json(user_ids) as ids from company_roles() where name like 'Т %'`;
        return new Map(rows.map((r) => [r.name as string, new Set(r.ids as string[])]));
      };
      await as(tx, w.max);
      let r = await get();
      expect([...r.keys()].sort()).toEqual(["Т Администраторы", "Т УК"]);
      const colors = await tx`select name, color from company_roles() where name like 'Т %' order by name`;
      expect(colors.map((c) => c.color)).toEqual(["#2563eb", null]);
      expect(r.get("Т Администраторы")).toEqual(new Set([w.max, w.anna, w.seller, w.sellerDeep]));
      // Видит только отдел продаж: чужих людей и их роли не узнать.
      await reach(tx, w.sa, w.admins, { see: { mode: "list", targets: [{ type: "unit", id: w.sales }] } });
      await as(tx, w.max);
      r = await get();
      expect([...r.keys()]).toEqual(["Т Администраторы"]);
      expect(r.get("Т Администраторы")).toEqual(new Set([w.max, w.seller, w.sellerDeep]));
      await as(tx, crypto.randomUUID());
      expect(await failure(tx, () => tx`select * from company_roles()`)).toContain("forbidden");
    });
  });

  test("свои списки: только владельцу, имя не повторяется, состав заменяется целиком", async () => {
    await scenario(async (tx) => {
      const w = await world(tx);
      await as(tx, w.max);
      const [{ id }] = await tx`select people_list_save(null, '  Мои   продавцы ', ${arr([w.seller, w.sellerDeep, w.seller])}::uuid[]) as id`;
      const get = () => tx`select id, name, array_to_json(user_ids) as ids from people_lists_get()`;
      expect(await get()).toHaveLength(1);
      expect((await get())[0].name).toBe("Мои продавцы");
      expect(new Set((await get())[0].ids)).toEqual(new Set([w.seller, w.sellerDeep]));
      expect(await failure(tx, () => tx`select people_list_save(null, 'мои продавцы', '{}'::uuid[])`)).toContain("people_list_exists");
      expect(await failure(tx, () => tx`select people_list_save(null, '  ', '{}'::uuid[])`)).toContain("people_list_name");
      await tx`select people_list_save(${id}, 'Продавцы', ${arr([w.anna])}::uuid[])`;
      expect((await get())[0]).toMatchObject({ name: "Продавцы", ids: [w.anna] });

      await as(tx, w.anna);
      expect(await get()).toHaveLength(0);
      expect(await failure(tx, () => tx`select people_list_save(${id}, 'Чужой', '{}'::uuid[])`)).toContain("people_list_not_found");
      await tx`select people_list_delete(${id})`;
      expect(await failure(tx, () => tx`select * from people_lists`)).toContain("permission denied");
      await as(tx, w.max);
      expect(await get()).toHaveLength(1);
      await tx`select people_list_delete(${id})`;
      expect(await get()).toHaveLength(0);
    });
  });
});
