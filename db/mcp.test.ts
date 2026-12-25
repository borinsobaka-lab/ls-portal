/**
 * Тесты учёта подключений ИИ-агентов (db/migrations/2026-12-25_zzzzzz_mcp.sql,
 * MCP.md): кто может подключать (тип «Управляющая компания», право `mcp.use`,
 * суперадминистратор — и только человек портала), код авторизации одноразовый
 * и на 5 минут, повтор кода отключает подключение, ротация refresh и отказ
 * при повторе, ключ доступа, проверка токена (срок, отключение, блокировка
 * человека), свои подключения и журнал, все подключения — суперадминистратору,
 * таблицы закрыты браузеру, уборка.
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

describe.skipIf(!url)("MCP — подключения ИИ-агентов (база)", () => {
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
        // Сценарий считает свои строки: то, что уже лежит в базе (стенд), —
        // в сторону на время транзакции, она откатывается.
        await tx`delete from mcp_calls`;
        await tx`delete from mcp_connections`;
        await tx`delete from mcp_clients`;
        await fn(tx as unknown as Tx);
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    }
  }
  async function as(tx: Tx, userId: string) {
    await tx`reset role`;
    await tx`select set_config('request.jwt.claim.sub', ${userId}::text, true)`;
    await tx`set local role authenticated`;
  }
  async function service(tx: Tx) {
    await tx`reset role`;
    await tx`select set_config('request.jwt.claim.sub', '', true)`;
    await tx`set local role service_role`;
  }
  async function root(tx: Tx) {
    await tx`reset role`;
    await tx`select set_config('request.jwt.claim.sub', '', true)`;
  }
  async function fails(tx: Tx, run: () => Promise<unknown>, code: string) {
    await tx`savepoint s`;
    let err = "";
    try {
      await run();
    } catch (e) {
      err = String((e as Error).message);
    }
    await tx`rollback to savepoint s`;
    expect(err).toContain(code);
  }

  /** Человек портала с ролью (права пересчитаны); тип — hq / partner / … */
  async function person(tx: Tx, name: string, type: string | null, perms: string[] = []) {
    await root(tx);
    await tx`set local session_replication_role = replica`;
    const [{ id }] =
      await tx`insert into auth.users (email) values (${`u-${crypto.randomUUID()}@example.com`}) returning id`;
    await tx`set local session_replication_role = origin`;
    const [{ id: studio }] = await tx`with s as (select id from studios where name = 'Т Клуб'), n as (
        insert into studios (name, format) select 'Т Клуб', 'packages' where not exists (select 1 from s) returning id)
      select id from s union all select id from n`;
    await tx`insert into profiles (id, studio_id, full_name, email) values (${id}, ${studio}, ${name}, 'x@example.com')
             on conflict (id) do update set full_name = excluded.full_name`;
    await tx`insert into portal_users (user_id, user_type) values (${id}, ${type})
             on conflict (user_id) do update set user_type = excluded.user_type`;
    const [{ id: role }] =
      await tx`insert into access_roles (name) values (${`Т ${name} ${crypto.randomUUID()}`}) returning id`;
    for (const perm of ["preview.tasks", ...perms]) {
      await tx`insert into access_role_permissions (role_id, perm_key) values (${role}, ${perm})`;
    }
    await tx`insert into access_assignments (role_id, subject_type, user_id, scope_type)
             values (${role}, 'user', ${id}, 'all')`;
    await tx`select access_flush()`;
    return id as string;
  }
  async function client(tx: Tx, id = "lfp_client_1") {
    await service(tx);
    await tx`select mcp_client_save(${id}, 'dcr', 'Claude', ${["https://claude.ai/api/mcp/auth_callback"]}::text[], '{}'::jsonb)`;
    return id;
  }
  /** Код → подключение с парой токенов. */
  async function connect(tx: Tx, user: string, tag: string, sections = ["tasks", "chats"]) {
    const clientId = await client(tx);
    await tx`select mcp_code_create(${user}::uuid, ${clientId}, 'https://claude.ai/api/mcp/auth_callback',
                                    'challenge', 'https://portal.test/api/mcp', ${sections}::text[], true, ${`code-${tag}`})`;
    const [{ c: code }] = await tx`select mcp_code_take(${`code-${tag}`}) as c`;
    expect(code.user_id).toBe(user);
    const [{ c }] =
      await tx`select mcp_connection_create(${`code-${tag}`}, ${`a-${tag}`}, ${`r-${tag}`}, 3600, 7776000) as c`;
    return c as { connection_id: string; user_id: string; sections: string[]; can_write: boolean };
  }
  const check = async (tx: Tx, hash: string) =>
    (await tx`select mcp_token_check(${hash}) as c`)[0].c as null | {
      user_id: string;
      connection_id: string;
      sections: string[];
      can_write: boolean;
      kind: string;
    };

  test("подключать могут сотрудник УК, человек с правом и суперадминистратор — и только человек портала", async () => {
    await scenario(async (tx) => {
      const hq = await person(tx, "Анна УК", "hq");
      const partner = await person(tx, "Борис Партнёр", "partner");
      const granted = await person(tx, "Вера С правом", "partner", ["mcp.use"]);
      const sa = await person(tx, "Глеб Супер", null, ["portal.admin"]);
      await root(tx);
      const can = async (id: string) => (await tx`select mcp_can_use(${id}::uuid) as c`)[0].c;
      expect(await can(hq)).toBe(true);
      expect(await can(partner)).toBe(false);
      expect(await can(granted)).toBe(true);
      expect(await can(sa)).toBe(true);
      expect(await can(crypto.randomUUID())).toBe(false);

      // Заблокированный сотрудник УК — нет.
      await tx`update portal_users set status = 'blocked' where user_id = ${hq}`;
      await tx`select access_flush()`;
      expect(await can(hq)).toBe(false);

      await as(tx, partner);
      expect((await tx`select mcp_status() as s`)[0].s.allowed).toBe(false);
      await as(tx, granted);
      expect((await tx`select mcp_status() as s`)[0].s).toEqual({ allowed: true, connections: 0 });

      // Нельзя — нет ни кода, ни ключа.
      await client(tx);
      await fails(
        tx,
        () =>
          tx`select mcp_code_create(${partner}::uuid, 'lfp_client_1', 'https://x', 'c', null, ${["tasks"]}::text[], true, 'h')`,
        "mcp_forbidden",
      );
      await fails(
        tx,
        () => tx`select mcp_key_create(${partner}::uuid, 'Ключ', ${["tasks"]}::text[], true, 'k', null)`,
        "mcp_forbidden",
      );
    });
  });

  test("код одноразовый; повтор кода отключает подключение; уведомление о новом агенте", async () => {
    await scenario(async (tx) => {
      const hq = await person(tx, "Анна УК", "hq");
      const c = await connect(tx, hq, "1");
      expect(c.sections).toEqual(["chats", "tasks"]);
      expect((await check(tx, "a-1"))?.user_id).toBe(hq);
      // refresh и чужой хэш запросы не открывают.
      expect(await check(tx, "r-1")).toBeNull();
      expect(await check(tx, "nope")).toBeNull();

      await root(tx);
      const notif = await tx`select kind, title, url from notif_items where user_id = ${hq}`;
      expect(notif.map((n) => n.kind)).toEqual(["portal.agent"]);
      expect(notif[0].url).toBe("/agents");

      // Код предъявили второй раз — подключение отключено.
      await service(tx);
      expect((await tx`select mcp_code_take('code-1') as c`)[0].c).toBeNull();
      expect(await check(tx, "a-1")).toBeNull();
      await as(tx, hq);
      const [{ l }] = await tx`select mcp_connections_list() as l`;
      expect(l).toHaveLength(1);
      expect(l[0].active).toBe(false);
    });
  });

  test("просроченный код не обменивается; неизвестные разделы отбрасываются, пустой список — ошибка", async () => {
    await scenario(async (tx) => {
      const hq = await person(tx, "Анна УК", "hq");
      await client(tx);
      await tx`select mcp_code_create(${hq}::uuid, 'lfp_client_1', 'https://x/cb', 'c', null, ${["tasks", "cash"]}::text[], false, 'old')`;
      await root(tx);
      expect((await tx`select sections from mcp_auth_codes where code_hash = 'old'`)[0].sections).toEqual(["tasks"]);
      await tx`update mcp_auth_codes set expires_at = now() - interval '1 second' where code_hash = 'old'`;
      await service(tx);
      expect((await tx`select mcp_code_take('old') as c`)[0].c).toBeNull();
      await fails(
        tx,
        () =>
          tx`select mcp_code_create(${hq}::uuid, 'lfp_client_1', 'https://x/cb', 'c', null, ${["cash"]}::text[], false, 'none')`,
        "mcp_no_sections",
      );
      await fails(
        tx,
        () =>
          tx`select mcp_code_create(${hq}::uuid, 'unknown', 'https://x/cb', 'c', null, ${["tasks"]}::text[], false, 'none')`,
        "mcp_unknown_client",
      );
    });
  });

  test("refresh: ротация, прежний access гаснет, повтор старого refresh позже минуты отключает", async () => {
    await scenario(async (tx) => {
      const hq = await person(tx, "Анна УК", "hq");
      const c = await connect(tx, hq, "1");
      const refresh = async (old: string, tag: string, clientId = "lfp_client_1") =>
        (
          await tx`select mcp_refresh_take(${old}, ${clientId}, ${`a-${tag}`}, ${`r-${tag}`}, 3600, 7776000) as r`
        )[0].r;

      // Чужой клиент не обновит.
      expect(await refresh("r-1", "x", "other")).toBeNull();
      const next = await refresh("r-1", "2");
      expect(next.connection_id).toBe(c.connection_id);
      expect(await check(tx, "a-1")).toBeNull();
      expect((await check(tx, "a-2"))?.user_id).toBe(hq);

      // Повтор сразу (сбой сети у клиента) — отказ, подключение живо.
      expect(await refresh("r-1", "3")).toBeNull();
      expect(await check(tx, "a-2")).not.toBeNull();

      // Повтор через две минуты — токен утёк: отключить.
      await root(tx);
      await tx`update mcp_tokens set replaced_at = now() - interval '2 minutes' where hash = 'r-1'`;
      await service(tx);
      expect(await refresh("r-1", "4")).toBeNull();
      expect(await check(tx, "a-2")).toBeNull();
      expect(await refresh("r-2", "5")).toBeNull();
    });
  });

  test("ключ доступа: срок, режим и разделы меняет владелец, отключение — сразу", async () => {
    await scenario(async (tx) => {
      const hq = await person(tx, "Анна УК", "hq");
      const other = await person(tx, "Дина УК", "hq");
      await service(tx);
      const [{ k }] =
        await tx`select mcp_key_create(${hq}::uuid, '  n8n  ', ${["kb", "tasks"]}::text[], false, 'key-1', now() + interval '30 days') as k`;
      expect(k.name).toBe("n8n");
      expect(k.kind).toBe("key");
      expect(k.active).toBe(true);
      const got = await check(tx, "key-1");
      expect(got).toMatchObject({ user_id: hq, kind: "key", can_write: false, sections: ["kb", "tasks"] });
      expect((got as unknown as { compact: boolean }).compact).toBe(false);
      // «Инструменты по запросу» — при создании и позже, в настройках подключения.
      const [{ k: lean }] =
        await tx`select mcp_key_create(${hq}::uuid, 'ChatGPT', ${["kb"]}::text[], true, 'key-compact', null, true) as k`;
      expect(lean.compact).toBe(true);
      expect((await check(tx, "key-compact")) as unknown).toMatchObject({ compact: true });
      await as(tx, hq);
      const [{ u: turned }] =
        await tx`select mcp_connection_update(${k.id}::uuid, '{"compact": true}'::jsonb) as u`;
      expect(turned.compact).toBe(true);
      expect(turned.sections).toEqual(["kb", "tasks"]);
      await service(tx);
      expect((await check(tx, "key-1")) as unknown).toMatchObject({ compact: true, can_write: false });
      await fails(
        tx,
        () => tx`select mcp_key_create(${hq}::uuid, '', ${["kb"]}::text[], false, 'key-2', null)`,
        "name_required",
      );
      await fails(
        tx,
        () => tx`select mcp_key_create(${hq}::uuid, 'x', ${["kb"]}::text[], false, 'key-2', now() - interval '1 day')`,
        "bad_expiry",
      );

      // Чужое подключение не поменять и не отключить.
      await as(tx, other);
      await fails(tx, () => tx`select mcp_connection_update(${k.id}::uuid, '{"can_write": true}'::jsonb)`, "not_found");
      await fails(tx, () => tx`select mcp_connection_revoke(${k.id}::uuid)`, "not_found");
      expect((await tx`select mcp_connections_list() as l`)[0].l).toEqual([]);

      await as(tx, hq);
      const [{ u }] =
        await tx`select mcp_connection_update(${k.id}::uuid, ${JSON.stringify({ can_write: true, sections: ["chats"], name: "Скрипт" })}::text::jsonb) as u`;
      expect(u).toMatchObject({ can_write: true, sections: ["chats"], name: "Скрипт" });
      await fails(
        tx,
        () => tx`select mcp_connection_update(${k.id}::uuid, '{"sections": []}'::jsonb)`,
        "mcp_no_sections",
      );
      expect(await (async () => (await service(tx), check(tx, "key-1")))()).toMatchObject({
        can_write: true,
        sections: ["chats"],
      });

      // Срок вышел — ключ не действует.
      await root(tx);
      await tx`update mcp_tokens set expires_at = now() - interval '1 second' where hash = 'key-1'`;
      await service(tx);
      expect(await check(tx, "key-1")).toBeNull();
      await root(tx);
      await tx`update mcp_tokens set expires_at = null where hash = 'key-1'`;
      await tx`update mcp_connections set expires_at = null where id = ${k.id}`;
      await service(tx);
      expect(await check(tx, "key-1")).not.toBeNull();

      await as(tx, hq);
      await tx`select mcp_connection_revoke(${k.id}::uuid)`;
      await service(tx);
      expect(await check(tx, "key-1")).toBeNull();
    });
  });

  test("заблокировали человека или сняли право — токен перестаёт действовать; отзыв токеном", async () => {
    await scenario(async (tx) => {
      const granted = await person(tx, "Вера С правом", "partner", ["mcp.use"]);
      const hq = await person(tx, "Анна УК", "hq");
      await connect(tx, granted, "g");
      await connect(tx, hq, "h");
      expect(await check(tx, "a-g")).not.toBeNull();

      await root(tx);
      await tx`delete from access_role_permissions where perm_key = 'mcp.use'`;
      await tx`select access_flush()`;
      await service(tx);
      expect(await check(tx, "a-g")).toBeNull();
      // И обновить токены нельзя.
      expect(
        (await tx`select mcp_refresh_take('r-g', 'lfp_client_1', 'a2', 'r2', 3600, 7776000) as r`)[0].r,
      ).toBeNull();

      await root(tx);
      await tx`update portal_users set status = 'blocked' where user_id = ${hq}`;
      await tx`select access_flush()`;
      await service(tx);
      expect(await check(tx, "a-h")).toBeNull();
      await root(tx);
      await tx`update portal_users set status = 'active' where user_id = ${hq}`;
      await tx`select access_flush()`;
      await service(tx);
      expect(await check(tx, "a-h")).not.toBeNull();

      // RFC 7009: клиент отзывает refresh — подключение отключено целиком.
      await tx`select mcp_token_revoke('r-h')`;
      expect(await check(tx, "a-h")).toBeNull();
    });
  });

  test("журнал — свой; все подключения — только суперадминистратору, он же отключает", async () => {
    await scenario(async (tx) => {
      const hq = await person(tx, "Анна УК", "hq");
      const other = await person(tx, "Дина УК", "hq");
      const sa = await person(tx, "Глеб Супер", null, ["portal.admin"]);
      const c = await connect(tx, hq, "1");
      await tx`select mcp_call_log(${c.connection_id}::uuid, ${hq}::uuid, 'tasks_list', true, null, 12)`;
      await tx`select mcp_call_log(${c.connection_id}::uuid, ${hq}::uuid, 'tasks_create', false, 'нет прав', 40)`;

      await as(tx, hq);
      const [{ l }] = await tx`select mcp_calls_list() as l`;
      expect(l.map((x: { tool: string }) => x.tool)).toEqual(["tasks_create", "tasks_list"]);
      expect(l[0]).toMatchObject({ ok: false, error: "нет прав", connection_name: "Claude" });
      const [{ l: page }] = await tx`select mcp_calls_list(null, ${l[0].id}::bigint, 10) as l`;
      expect(page.map((x: { tool: string }) => x.tool)).toEqual(["tasks_list"]);
      const [{ l: mine }] = await tx`select mcp_connections_list() as l`;
      expect(mine[0]).toMatchObject({ calls_count: 2, active: true, redirect_host: "claude.ai" });

      await as(tx, other);
      expect((await tx`select mcp_calls_list() as l`)[0].l).toEqual([]);
      await fails(tx, () => tx`select mcp_admin_overview()`, "forbidden");
      await fails(tx, () => tx`select mcp_admin_revoke(${c.connection_id}::uuid)`, "forbidden");

      await as(tx, sa);
      const [{ o }] = await tx`select mcp_admin_overview() as o`;
      expect(o.calls_7d).toBe(2);
      expect(o.errors_7d).toBe(1);
      expect(o.connections).toHaveLength(1);
      expect(o.connections[0]).toMatchObject({ user_name: "Анна УК", calls_7d: 2 });
      await tx`select mcp_admin_revoke(${c.connection_id}::uuid)`;
      await service(tx);
      expect(await check(tx, "a-1")).toBeNull();
    });
  });

  test("таблицы закрыты браузеру, серверные функции — только service_role", async () => {
    await scenario(async (tx) => {
      const hq = await person(tx, "Анна УК", "hq");
      await connect(tx, hq, "1");
      await as(tx, hq);
      for (const table of ["mcp_clients", "mcp_connections", "mcp_auth_codes", "mcp_tokens", "mcp_calls"]) {
        await fails(tx, () => tx.unsafe(`select * from ${table}`), "permission denied");
      }
      await fails(tx, () => tx`select mcp_token_check('a-1')`, "permission denied");
      await fails(tx, () => tx`select mcp_can_use(${hq}::uuid)`, "permission denied");
      await fails(
        tx,
        () => tx`select mcp_key_create(${hq}::uuid, 'x', ${["kb"]}::text[], true, 'h', null)`,
        "permission denied",
      );
      await fails(tx, () => tx`select mcp_code_take('code-1')`, "permission denied");
      await fails(tx, () => tx`select mcp_housekeeping()`, "permission denied");
    });
  });

  test("уборка: старый журнал, просроченные токены, брошенные клиенты и подключения", async () => {
    await scenario(async (tx) => {
      const hq = await person(tx, "Анна УК", "hq");
      const c = await connect(tx, hq, "1");
      await tx`select mcp_client_save('lfp_orphan_1', 'dcr', 'Брошенный', ${["https://x/cb"]}::text[], '{}'::jsonb)`;
      await tx`select mcp_call_log(${c.connection_id}::uuid, ${hq}::uuid, 'tasks_list', true, null, 1)`;
      await root(tx);
      await tx`update mcp_calls set created_at = now() - interval '91 days'`;
      await tx`update mcp_clients set created_at = now() - interval '2 days'`;
      await tx`update mcp_tokens set expires_at = now() - interval '40 days'`;
      await tx`update mcp_connections set created_at = now() - interval '60 days'`;
      await service(tx);
      await tx`select mcp_housekeeping()`;
      await root(tx);
      expect((await tx`select count(*)::int as n from mcp_calls`)[0].n).toBe(0);
      expect((await tx`select count(*)::int as n from mcp_tokens`)[0].n).toBe(0);
      expect((await tx`select id from mcp_clients order by id`).map((r) => r.id)).toEqual(["lfp_client_1"]);
      // Подключение без живых токенов больше 30 дней — отключено.
      expect((await tx`select revoked_at from mcp_connections`)[0].revoked_at).not.toBeNull();
    });
  });

  // db/migrations/2026-12-26_a_mcp_core.sql — правки по аудиту.
  test("запрос агента узнаётся по токену; предмет вызова — в журнале; журнал ролей помечает агента", async () => {
    await scenario(async (tx) => {
      const hq = await person(tx, "Анна УК", "hq");
      const c = await connect(tx, hq, "1");
      await tx`select mcp_call_log(${c.connection_id}::uuid, ${hq}::uuid, 'tasks_update', true, null, 5, 'task_number=15 status=done')`;
      await as(tx, hq);
      const [{ l }] = await tx`select mcp_calls_list() as l`;
      expect(l[0]).toMatchObject({ tool: "tasks_update", subject: "task_number=15 status=done" });

      expect((await tx`select mcp_request() as r`)[0].r).toBe(false);
      await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: hq, role: "authenticated", mcp_connection: c.connection_id })}, true)`;
      expect((await tx`select mcp_request() as r`)[0].r).toBe(true);
      expect((await tx`select mcp_request_connection() as r`)[0].r).toBe(c.connection_id);
      await root(tx);
      await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: hq, mcp_connection: c.connection_id })}, true)`;
      await tx`select access_log_add('test.agent', 'проверка')`;
      const [row] = await tx`select details from access_log where action = 'test.agent'`;
      expect(row.details.agent).toBe(c.connection_id);
      await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: hq, mcp_connection: "не uuid" })}, true)`;
      expect((await tx`select mcp_request() as r`)[0].r).toBe(false);
      await tx`select set_config('request.jwt.claims', '', true)`;
    });
  });

  test("тот же клиент подключён заново — прежнее подключение заменяется; не больше 30 живых", async () => {
    await scenario(async (tx) => {
      const hq = await person(tx, "Анна УК", "hq");
      const first = await connect(tx, hq, "1");
      const second = await connect(tx, hq, "2");
      await service(tx);
      expect(await check(tx, "a-1")).toBeNull();
      expect((await check(tx, "a-2"))?.connection_id).toBe(second.connection_id);
      await as(tx, hq);
      const [{ l }] = await tx`select mcp_connections_list() as l`;
      const active = l.filter((x: { active: boolean }) => x.active);
      expect(active.map((x: { id: string }) => x.id)).toEqual([second.connection_id]);
      expect(first.connection_id).not.toBe(second.connection_id);

      await service(tx);
      for (let i = 0; i < 29; i++) {
        await tx`select mcp_key_create(${hq}::uuid, ${`Ключ ${i}`}, ${["tasks"]}::text[], false, ${`k-${i}`}, null)`;
      }
      await client(tx, "lfp_client_2");
      await tx`select mcp_code_create(${hq}::uuid, 'lfp_client_2', 'https://claude.ai/api/mcp/auth_callback',
                                      'challenge', null, ${["tasks"]}::text[], true, 'code-x')`;
      await tx`select mcp_code_take('code-x')`;
      await fails(tx, () => tx`select mcp_connection_create('code-x', 'a-x', 'r-x', 3600, 7776000)`, "mcp_too_many");
    });
  });
});
