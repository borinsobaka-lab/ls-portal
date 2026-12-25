/**
 * Тесты исправлений «Пользователей и ролей» по аудиту MCP
 * (db/migrations/2026-12-26_b_access_escalation_fixes.sql): роль не получает
 * прав, которых нет у правящего, и своя роль не правится; должность с ролями
 * и тип «Управляющая компания» не выдаются в обход проверок; чужую карточку
 * открывает только тот, кто видит человека в списке; себя руководителем
 * подразделения не назначают. В каждом сценарии — и законное действие.
 *
 * Нужна база с полной схемой:
 *   bash db/test/build-schema.sh postgres://postgres@localhost:5432/base40_test
 *   TEST_SCHEMA_DATABASE_URL=postgres://postgres@localhost:5432/base40_test bun test db
 * Без переменной тесты пропускаются. Каждый сценарий откатывается.
 */
import { SQL } from "bun";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

const url = process.env.TEST_SCHEMA_DATABASE_URL;

type Tx = SQL;
type Row = Record<string, unknown>;

class Rollback extends Error {}

describe.skipIf(!url)("доступы: повышение прав закрыто (база)", () => {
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

  async function account(tx: Tx, name: string, studioId: string): Promise<string> {
    await tx`set local session_replication_role = replica`;
    const [{ id }] = await tx`
      insert into auth.users (email) values (${`u-${crypto.randomUUID()}@example.com`}) returning id`;
    await tx`set local session_replication_role = origin`;
    await tx`insert into profiles (id, studio_id, full_name) values (${id}, ${studioId}, ${name})
             on conflict (id) do update set full_name = excluded.full_name`;
    return id as string;
  }

  async function studio(tx: Tx, format = "packages", brand: string | null = null): Promise<string> {
    const [{ id }] = await tx`
      insert into studios (name, format, brand_id)
      values (${`Клуб ${crypto.randomUUID().slice(0, 4)}`}, ${format}, ${brand})
      returning id`;
    return id as string;
  }

  /** Человек портала с ролями (по системному ключу) — как сервер. */
  async function portal(
    tx: Tx,
    name: string,
    home: string,
    roles: { key: string; scope?: "all" | "studios" | "brands"; ids?: string[] }[] = [],
  ): Promise<string> {
    const id = await account(tx, name, home);
    await tx`insert into portal_users (user_id) values (${id})`;
    for (const r of roles) {
      await tx`
        insert into access_assignments (role_id, subject_type, user_id, scope_type, scope_ids)
        values ((select id from access_roles where system_key = ${r.key}), 'user', ${id},
                ${r.scope ?? "all"}, ${r.ids ?? []}::uuid[])`;
    }
    await tx`select access_flush()`;
    return id;
  }

  async function roleId(tx: Tx, key: string): Promise<string> {
    const [{ id }] = await tx`select id from access_roles where system_key = ${key}`;
    return id as string;
  }

  async function newRole(tx: Tx, name: string, perms: string[]): Promise<string> {
    const [{ id }] = await tx`insert into access_roles (name) values (${name}) returning id`;
    for (const p of perms) {
      const [key, level] = p.split("=");
      await tx`insert into access_role_permissions (role_id, perm_key, level)
               values (${id}, ${key}, ${level ?? "on"})`;
    }
    return id as string;
  }

  async function as(tx: Tx, userId: string) {
    await tx`select set_config('request.jwt.claim.sub', ${userId}::text, true)`;
    await tx`set local role authenticated`;
  }
  async function asServer(tx: Tx) {
    await tx`reset role`;
    await tx`select set_config('request.jwt.claim.sub', '', true)`;
  }

  const json = (v: unknown) => JSON.stringify(v);
  const perm = (perm_key: string, level = "on", target_id: string | null = null) => ({
    perm_key,
    target_id,
    level,
  });

  async function rolePerms(tx: Tx, id: string): Promise<string[]> {
    const rows = await tx`select perm_key || '=' || level as p from access_role_permissions
                           where role_id = ${id} order by 1`;
    return rows.map((r: Row) => r.p as string);
  }

  test("роль: добавить можно только свои права; свою роль не правят", async () => {
    await scenario(async (tx) => {
      const s1 = await studio(tx);
      const sa = await portal(tx, "Суперадмин", s1, [{ key: "superadmin" }]);
      // «Администратор портала»: роли, пользователи всей сети, структура, журнал — без баз знаний.
      const admin = await portal(tx, "Администратор", s1, [{ key: "portal_admin" }]);
      const other = await newRole(tx, "Помощник", ["audit.view", "kb.admin"]);
      // Только «Управляет ролями» — без пользователей сети.
      const rolesOnly = await newRole(tx, "Ведёт роли", ["roles.manage"]);
      const narrow = await portal(tx, "Ведущий ролей", s1);
      await tx`insert into access_assignments (role_id, subject_type, user_id, scope_type)
               values (${rolesOnly}, 'user', ${narrow}, 'all')`;
      await tx`select access_flush()`;
      expect(sa).toBeTruthy();

      await as(tx, admin);
      // Право, которого у самого нет, — ни в новую роль, ни в чужую.
      const create = await failure(
        tx,
        () =>
          tx`select access_role_save(${json({ name: "Лазейка", permissions: [perm("kb.admin")] })}::text::jsonb)`,
      );
      expect(create).toContain("access_role_grant");
      const add = await failure(
        tx,
        () =>
          tx`select access_role_save(${json({
            id: other,
            name: "Помощник",
            permissions: [perm("audit.view"), perm("kb.admin"), perm("academy.admin")],
          })}::text::jsonb)`,
      );
      expect(add).toContain("access_role_grant");
      // Свои права — можно; чужое право, уже бывшее в роли, остаётся.
      await tx`select access_role_save(${json({
        id: other,
        name: "Помощник",
        permissions: [perm("audit.view"), perm("kb.admin"), perm("structure.manage")],
      })}::text::jsonb)`;
      expect(await rolePerms(tx, other)).toEqual([
        "audit.view=on",
        "kb.admin=on",
        "structure.manage=on",
      ]);
      // Администратор всех пользователей добавляет и права «в клубе».
      const [{ id: clubRole }] = await tx`select access_role_save(${json({
        name: "Клубная",
        permissions: [perm("studio.tier", "admin"), perm("club.schedule")],
      })}::text::jsonb) id`;
      expect(await rolePerms(tx, clubRole as string)).toEqual([
        "club.schedule=on",
        "studio.tier=admin",
      ]);

      // Своя роль: права и «Кому можно» — нет, название — да.
      const mine = await roleId(tx, "portal_admin");
      const [{ locked }] = await tx`select locked from access_roles where id = ${mine}`;
      expect(locked).toBe(false);
      {
        const before = (await rolePerms(tx, mine)).map((p) => {
          const [k, l] = p.split("=");
          return perm(k, l);
        });
        const self = await failure(
          tx,
          () =>
            tx`select access_role_save(${json({
              id: mine,
              name: "Администратор портала",
              permissions: before.filter((p) => p.perm_key !== "audit.view"),
            })}::text::jsonb)`,
        );
        expect(self).toContain("access_role_self");
        const reach = await failure(
          tx,
          () =>
            tx`select access_role_save(${json({
              id: mine,
              name: "Администратор портала",
              permissions: before,
              reach: { see: { mode: "list", targets: [] } },
            })}::text::jsonb)`,
        );
        expect(reach).toContain("access_role_self");
        await tx`select access_role_save(${json({
          id: mine,
          name: "Администратор портала (сеть)",
          description: "Новое описание",
          permissions: before,
        })}::text::jsonb)`;
        const [{ name }] = await tx`select name from access_roles where id = ${mine}`;
        expect(name).toBe("Администратор портала (сеть)");
      }

      // Без «всех пользователей» права «в клубе» в роль не добавить.
      await as(tx, narrow);
      const club = await failure(
        tx,
        () =>
          tx`select access_role_save(${json({
            name: "Клубная 2",
            permissions: [perm("studio.tier", "owner")],
          })}::text::jsonb)`,
      );
      expect(club).toContain("access_role_grant");
      const [{ id: okRole }] = await tx`select access_role_save(${json({
        name: "Тоже ведёт роли",
        permissions: [perm("roles.manage")],
      })}::text::jsonb) id`;
      expect(await rolePerms(tx, okRole as string)).toEqual(["roles.manage=on"]);

      // Суперадминистратору — как раньше.
      await as(tx, sa);
      await tx`select access_role_save(${json({
        id: rolesOnly,
        name: "Ведёт роли",
        permissions: [perm("roles.manage"), perm("kb.admin")],
      })}::text::jsonb)`;
      expect(await rolePerms(tx, rolesOnly)).toEqual(["kb.admin=on", "roles.manage=on"]);
    });
  });

  test("должность с ролями: не выдаётся тем, кто эти права выдать не может", async () => {
    await scenario(async (tx) => {
      const s1 = await studio(tx);
      const sa = await portal(tx, "Суперадмин", s1, [{ key: "superadmin" }]);
      const admin = await portal(tx, "Администратор", s1, [{ key: "portal_admin" }]);
      const partner = await portal(tx, "Партнёр", s1, [
        { key: "studio_owner", scope: "studios", ids: [s1] },
      ]);
      const target = await portal(tx, "Сотрудница", s1);
      const [{ id: rich }] =
        await tx`insert into org_positions (name) values ('Методист') returning id`;
      const [{ id: plain }] =
        await tx`insert into org_positions (name) values ('Стажёр') returning id`;
      const [{ id: audit }] =
        await tx`insert into org_positions (name) values ('Ревизор') returning id`;
      await tx`insert into access_assignments (role_id, subject_type, position_id)
               values (${await roleId(tx, "kb_admin")}, 'position', ${rich})`;
      const auditRole = await newRole(tx, "Смотрит журнал", ["audit.view"]);
      await tx`insert into access_assignments (role_id, subject_type, position_id)
               values (${auditRole}, 'position', ${audit})`;
      await tx`select access_flush()`;
      const fresh = await account(tx, "Новенькая", s1);

      await as(tx, admin);
      // Должность даёт «Администратора знаний», которого у администратора портала нет.
      const denied = await failure(
        tx,
        () => tx`select access_user_save(${target}, ${json({ position_id: rich })}::text::jsonb)`,
      );
      expect(denied).toContain("access_structure_grant");
      expect(
        (
          await tx`select 1 from access_user_rights where user_id = ${target} and 'kb.admin' = any (rights)`
        ).length,
      ).toBe(0);
      // Должность без ролей и с правами, что есть у самого, — как раньше.
      await tx`select access_user_save(${target}, ${json({ position_id: plain, note: "стажировка" })}::text::jsonb)`;
      await tx`select access_user_save(${target}, ${json({ position_id: audit })}::text::jsonb)`;
      const [{ rights }] =
        await tx`select rights from access_user_rights where user_id = ${target}`;
      expect(rights).toContain("audit.view");
      await tx`select access_user_save(${target}, ${json({ position_id: "" })}::text::jsonb)`;

      // Новый человек сразу с такой должностью — тоже нет.
      const created = await failure(
        tx,
        () =>
          tx`select access_user_save(${fresh}, ${json({ position_id: rich, first_name: "Анна", last_name: "Новикова" })}::text::jsonb)`,
      );
      expect(created).toContain("access_structure_grant");

      // Партнёр: человек, которого он завёл, — без должности с ролями, с обычной — да.
      await as(tx, partner);
      await tx`select access_user_save(${fresh}, ${json({ first_name: "Анна", last_name: "Новикова", position_id: plain })}::text::jsonb)`;
      const byPartner = await failure(
        tx,
        () => tx`select access_user_save(${fresh}, ${json({ position_id: audit })}::text::jsonb)`,
      );
      expect(byPartner).toContain("access_structure_grant");
      await tx`select access_user_save(${fresh}, ${json({ note: "из клуба", phone: "+7 900" })}::text::jsonb)`;

      // Суперадминистратор — любую.
      await as(tx, sa);
      await tx`select access_user_save(${target}, ${json({ position_id: rich })}::text::jsonb)`;
      expect(
        (
          await tx`select 1 from access_user_rights where user_id = ${target} and 'kb.admin' = any (rights)`
        ).length,
      ).toBe(1);
    });
  });

  test("тип «Управляющая компания»: ставит администратор сети или человек с mcp.use", async () => {
    await scenario(async (tx) => {
      const s1 = await studio(tx);
      const sa = await portal(tx, "Суперадмин", s1, [{ key: "superadmin" }]);
      const admin = await portal(tx, "Администратор", s1, [{ key: "portal_admin" }]);
      const partner = await portal(tx, "Партнёр", s1, [
        { key: "studio_owner", scope: "studios", ids: [s1] },
      ]);
      const agentRole = await newRole(tx, "С агентами", ["mcp.use"]);
      const partner2 = await portal(tx, "Партнёр с агентом", s1, [
        { key: "studio_owner", scope: "studios", ids: [s1] },
      ]);
      await tx`insert into access_assignments (role_id, subject_type, user_id, scope_type)
               values (${agentRole}, 'user', ${partner2}, 'all')`;
      await tx`select access_flush()`;
      const fresh = await account(tx, "Новенькая", s1);
      const fresh2 = await account(tx, "Вторая", s1);
      expect(sa).toBeTruthy();

      await as(tx, partner);
      const create = await failure(
        tx,
        () =>
          tx`select access_user_save(${fresh}, ${json({ user_type: "hq", first_name: "А", last_name: "Б" })}::text::jsonb)`,
      );
      expect(create).toContain("access_hq_forbidden");
      await tx`select access_user_save(${fresh}, ${json({ user_type: "studio", first_name: "А", last_name: "Б" })}::text::jsonb)`;
      const update = await failure(
        tx,
        () => tx`select access_user_save(${fresh}, ${json({ user_type: "hq" })}::text::jsonb)`,
      );
      expect(update).toContain("access_hq_forbidden");
      await asServer(tx);
      expect((await tx`select mcp_can_use(${fresh}) ok`)[0].ok).toBe(false);

      // С правом mcp.use — можно.
      await as(tx, partner2);
      await tx`select access_user_save(${fresh2}, ${json({ user_type: "hq", first_name: "В", last_name: "Г" })}::text::jsonb)`;

      // Администратор всех пользователей — можно; тип уже «УК» — партнёр правит прочее.
      await as(tx, admin);
      await tx`select access_user_save(${fresh}, ${json({ user_type: "hq" })}::text::jsonb)`;
      await as(tx, partner);
      await tx`select access_user_save(${fresh}, ${json({ user_type: "hq", note: "заметка" })}::text::jsonb)`;
      await tx`select access_user_save(${fresh}, ${json({ user_type: "partner" })}::text::jsonb)`;
      const [{ user_type }] = await tx`select user_type from portal_users where user_id = ${fresh}`;
      expect(user_type).toBe("partner");
    });
  });

  test("карточка, «Откуда права», «Кому можно»: только тех, кого видно в списке", async () => {
    await scenario(async (tx) => {
      const s1 = await studio(tx);
      const s2 = await studio(tx);
      const sa = await portal(tx, "Суперадмин", s1, [{ key: "superadmin" }]);
      const partner = await portal(tx, "Партнёр", s1, [
        { key: "studio_owner", scope: "studios", ids: [s1] },
      ]);
      const mine = await portal(tx, "Свой тренер", s1, [
        { key: "trainer", scope: "studios", ids: [s1] },
      ]);
      const foreign = await portal(tx, "Чужой тренер", s2, [
        { key: "trainer", scope: "studios", ids: [s2] },
      ]);
      const hq = await portal(tx, "Сотрудник УК", s1, [{ key: "kb_admin" }]);
      const auditRole = await newRole(tx, "Смотрит журнал", ["audit.view"]);
      const auditor = await portal(tx, "Ревизор", s1);
      await tx`insert into access_assignments (role_id, subject_type, user_id, scope_type)
               values (${auditRole}, 'user', ${auditor}, 'all')`;
      await tx`select access_flush()`;
      expect(sa).toBeTruthy();

      await as(tx, partner);
      const listed = (await tx`select user_id from access_users()`).map((r: Row) => r.user_id);
      expect(listed).toContain(mine);
      expect(listed).not.toContain(foreign);
      expect(listed).not.toContain(hq);
      for (const id of [foreign, hq]) {
        expect(await failure(tx, () => tx`select access_user(${id})`)).toContain(
          "access_forbidden",
        );
        expect(await failure(tx, () => tx`select * from access_explain(${id})`)).toContain(
          "access_forbidden",
        );
        expect(await failure(tx, () => tx`select access_user_reach_get(${id})`)).toContain(
          "access_forbidden",
        );
        expect(
          await failure(tx, () => tx`select access_user_reach_people(${id}, 'see')`),
        ).toContain("access_forbidden");
      }
      // Кто в списке — карточка открывается целиком; своя — тоже.
      for (const id of listed as string[]) {
        const [{ card }] = await tx`select access_user(${id}) card`;
        expect((card as Row).user_id).toBe(id);
        await tx`select * from access_explain(${id})`;
        await tx`select access_user_reach_get(${id})`;
        await tx`select access_user_reach_people(${id}, 'message')`;
      }
      expect(listed).toContain(partner);

      // Журнал, роли, структура — видят всех, как в списке.
      await as(tx, auditor);
      const [{ card }] = await tx`select access_user(${hq}) card`;
      expect((card as Row).user_id).toBe(hq);
      expect((await tx`select * from access_explain(${foreign})`).length).toBeGreaterThan(0);
      await tx`select access_user_reach_get(${foreign})`;

      // Без прав управления — только себя.
      await as(tx, mine);
      await tx`select access_user(${mine})`;
      await tx`select * from access_explain(${mine})`;
      expect(await failure(tx, () => tx`select access_user(${partner})`)).toContain(
        "access_forbidden",
      );
    });
  });

  test("себя руководителем подразделения не назначают", async () => {
    await scenario(async (tx) => {
      const s1 = await studio(tx);
      const sa = await portal(tx, "Суперадмин", s1, [{ key: "superadmin" }]);
      const admin = await portal(tx, "Администратор", s1, [{ key: "portal_admin" }]);
      const worker = await portal(tx, "Сотрудница", s1);
      const [{ id: unit }] = await tx`insert into org_units (name) values ('Отдел') returning id`;

      await as(tx, admin);
      for (const role of ["head", "deputy"]) {
        expect(
          await failure(tx, () => tx`select org_member_set(${unit}, ${admin}, ${role})`),
        ).toContain("access_structure_self");
      }
      await tx`select org_member_set(${unit}, ${worker}, 'head')`;
      await tx`select org_member_set(${unit}, ${admin}, 'member')`;
      await tx`select org_member_set(${unit}, ${admin}, null)`;
      const rows =
        await tx`select user_id, member_role from org_unit_members where unit_id = ${unit}`;
      expect(rows.map((r: Row) => `${r.user_id}:${r.member_role}`)).toEqual([`${worker}:head`]);

      await as(tx, sa);
      await tx`select org_member_set(${unit}, ${sa}, 'head')`;
      await asServer(tx);
      expect(
        (
          await tx`select 1 from org_unit_members where unit_id = ${unit} and user_id = ${sa} and member_role = 'head'`
        ).length,
      ).toBe(1);
    });
  });
});
