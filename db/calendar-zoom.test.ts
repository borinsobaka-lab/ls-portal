/**
 * Тесты звонка в Zoom (db/migrations/2026-12-26_s_calendar_zoom.sql): кому
 * можно выбрать Zoom, когда событию нужна встреча, её ссылка, серия и
 * изменённое повторение, удаление встречи вместе с событием.
 * Запуск — как у db/calendar.test.ts. Каждый сценарий откатывается.
 */
import { SQL } from "bun";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

const url = process.env.TEST_SCHEMA_DATABASE_URL;
type Tx = SQL;
class Rollback extends Error {}
type Claim = { event_id: string; user_id: string; meeting_id: string | null; dirty_at: string };

describe.skipIf(!url)("календарь: Zoom (база)", () => {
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
  async function staff(tx: Tx, name: string): Promise<string> {
    const [{ id: studio }] =
      await tx`insert into studios (name, format) values ('Тест', 'packages') returning id`;
    await tx`set local session_replication_role = replica`;
    const [{ id }] =
      await tx`insert into auth.users (email) values (${`u-${crypto.randomUUID()}@example.com`}) returning id`;
    await tx`set local session_replication_role = origin`;
    await tx`insert into user_roles (user_id, studio_id, role) values (${id}, ${studio}, 'admin'::app_role)`;
    await tx`insert into profiles (id, studio_id, full_name, email) values (${id}, ${studio}, ${name}, 'x@example.com')
             on conflict (id) do update set full_name = excluded.full_name`;
    return id;
  }
  const as = (tx: Tx, uid: string) =>
    tx`select set_config('request.jwt.claim.sub', ${uid}, true),
              set_config('request.jwt.claims', ${JSON.stringify({ sub: uid, role: "authenticated" })}, true)`;
  const connect = (tx: Tx, uid: string) =>
    tx`insert into cal_zoom_accounts (user_id, zoom_email, token_cipher) values (${uid}, 'z@example.com', 'x')`;
  const save = async (tx: Tx, id: string | null, p: Record<string, unknown>): Promise<string> =>
    (await tx`select cal_event_save(${id}::uuid, ${JSON.stringify(p)}::text::jsonb) as r`)[0].r;
  const get = async (tx: Tx, id: string) => (await tx`select cal_event_get(${id}, null) as r`)[0].r;
  const claim = async (tx: Tx, event: string | null = null): Promise<Claim[]> =>
    (await tx`select cal_zoom_claim(20, ${event}::uuid) as r`)[0].r;
  const finish = (tx: Tx, c: Claim, meeting: string | null, link: string | null) =>
    tx`select cal_zoom_finish(${c.event_id}, ${c.user_id}, ${c.dirty_at}::text::timestamptz, ${meeting}, ${link})`;
  const purge = async (tx: Tx): Promise<string[]> =>
    (await tx`select meeting_id from cal_zoom_purge order by id`).map(
      (r: { meeting_id: string }) => r.meeting_id,
    );
  const base = {
    title: "Планёрка",
    starts_at: "2027-02-01T10:00:00Z",
    ends_at: "2027-02-01T11:00:00Z",
    video: true,
    call_provider: "zoom",
  };

  test("Zoom выбирает только подключивший; правит и коллега без Zoom", async () => {
    await scenario(async (tx) => {
      const a = await staff(tx, "Анна");
      const b = await staff(tx, "Борис");
      await as(tx, a);
      expect(await failure(tx, () => save(tx, null, base))).toContain("cal_zoom_not_connected");
      await connect(tx, a);
      const id = await save(tx, null, { ...base, attendees: [b] });
      expect((await get(tx, id)).zoom.state).toBe("pending");
      const [c] = await claim(tx, id);
      expect(c.user_id).toBe(a);
      // Аренда: второй контейнер ту же встречу не берёт.
      expect(await claim(tx, id)).toHaveLength(0);
      await finish(tx, c, "111", "https://zoom.us/j/111");
      const e = await get(tx, id);
      expect(e.call_provider).toBe("zoom");
      expect(e.zoom).toMatchObject({ state: "ready", url: "https://zoom.us/j/111" });
      await as(tx, b);
      const [{ r: join }] = await tx`select cal_event_call_join(${id}) as r`;
      expect(join).toMatchObject({ provider: "zoom", link: "https://zoom.us/j/111" });
      expect(join.needs_room).toBe(false);
      // Правка без Zoom у правящего: выбор и встреча остаются за Анной.
      await tx`update cal_calendars set kind = 'shared' where id = (select calendar_id from cal_events where id = ${id})`;
      await tx`insert into cal_calendar_access (calendar_id, subject, user_id, level)
               select calendar_id, 'user', ${b}, 'edit' from cal_events where id = ${id}`;
      await save(tx, id, { title: "Планёрка 2", video: true, call_provider: "zoom" });
      const [again] = await claim(tx, id);
      expect(again).toMatchObject({ user_id: a, meeting_id: "111" });
    });
  });

  test("описание встречу не трогает, время — да; удаление убирает её из Zoom", async () => {
    await scenario(async (tx) => {
      const a = await staff(tx, "Анна");
      await as(tx, a);
      await connect(tx, a);
      const id = await save(tx, null, base);
      await finish(tx, (await claim(tx))[0], "111", "https://zoom.us/j/111");
      await save(tx, id, { description: "Повестка" });
      expect(await claim(tx)).toHaveLength(0);
      await save(tx, id, { ends_at: "2027-02-01T12:00:00Z" });
      expect(await claim(tx)).toHaveLength(1);
      await tx`select cal_event_delete(${id}, null)`;
      expect(await purge(tx)).toEqual(["111"]);
      const [{ r: jobs }] = await tx`select cal_zoom_purge_claim(20, null) as r`;
      expect(jobs).toHaveLength(1);
      await tx`select cal_zoom_purge_finish(${jobs[0].id}, true)`;
      expect(await purge(tx)).toEqual([]);
    });
  });

  test("звонок выключили, сменили на LadyFit Meet, удалили календарь", async () => {
    await scenario(async (tx) => {
      const a = await staff(tx, "Анна");
      await as(tx, a);
      await connect(tx, a);
      const [{ r: cal }] =
        await tx`select cal_calendar_save(null, '{"name":"Общий","color":"blue"}'::jsonb) as r`;
      for (const [n, change] of [
        ["1", { video: false }],
        ["2", { call_provider: "meet" }],
      ] as const) {
        const id = await save(tx, null, base);
        await finish(tx, (await claim(tx))[0], n, `https://zoom.us/j/${n}`);
        await save(tx, id, change);
        expect((await get(tx, id)).zoom).toBeNull();
      }
      await save(tx, null, { ...base, calendar_id: cal });
      await finish(tx, (await claim(tx))[0], "3", "https://zoom.us/j/3");
      await tx`select cal_calendar_delete(${cal})`;
      expect(await purge(tx)).toEqual(["1", "2", "3"]);
    });
  });

  test("комната LadyFit Meet убирается, когда звонок переводят в Zoom", async () => {
    await scenario(async (tx) => {
      const a = await staff(tx, "Анна");
      await as(tx, a);
      await connect(tx, a);
      const id = await save(tx, null, { ...base, call_provider: undefined });
      await tx`select cal_event_call_set_room(${id}, 'room1', 'https://k/room1')`;
      await save(tx, id, { call_provider: "zoom" });
      const rows = await tx`select room_id from chat_call_room_purge where call_id = ${id}`;
      expect(rows).toHaveLength(1);
      const [{ r }] =
        await tx`select cal_event_call_set_room(${id}, 'room2', 'https://k/room2') as r`;
      expect(r.used).toBe(false);
    });
  });

  test("серия — одна встреча; изменённое повторение — по её ссылке", async () => {
    await scenario(async (tx) => {
      const a = await staff(tx, "Анна");
      await as(tx, a);
      await connect(tx, a);
      const id = await save(tx, null, { ...base, rrule: { freq: "daily" } });
      const [c] = await claim(tx);
      expect((c as unknown as { recurring: boolean }).recurring).toBe(true);
      await finish(tx, c, "9", "https://zoom.us/j/9");
      const [{ r: one }] = await tx`select cal_event_occurrence_save(${id}, '2027-02-03T10:00:00Z',
        '{"title":"Особая","starts_at":"2027-02-03T12:00:00Z","ends_at":"2027-02-03T13:00:00Z"}'::jsonb) as r`;
      expect(await claim(tx)).toHaveLength(0);
      expect((await get(tx, one)).zoom.url).toBe("https://zoom.us/j/9");
      // Повторение отменили — встреча серии живёт.
      await tx`select cal_event_delete(${one}, null)`;
      expect(await purge(tx)).toEqual([]);
      const [{ r: two }] = await tx`select cal_event_occurrence_save(${id}, '2027-02-04T10:00:00Z',
        '{"title":"Ещё"}'::jsonb) as r`;
      // Серию перевели на LadyFit Meet — повторению с Zoom нужна своя встреча.
      await save(tx, id, { call_provider: "meet" });
      expect(await purge(tx)).toEqual(["9"]);
      expect((await claim(tx)).map((x) => x.event_id)).toEqual([two]);
    });
  });

  test("событие удалили, пока встреча создавалась, — она уходит в очередь удаления", async () => {
    await scenario(async (tx) => {
      const a = await staff(tx, "Анна");
      await as(tx, a);
      await connect(tx, a);
      const id = await save(tx, null, base);
      const [c] = await claim(tx);
      await tx`select cal_event_delete(${id}, null)`;
      await finish(tx, c, "77", "https://zoom.us/j/77");
      expect(await purge(tx)).toEqual(["77"]);
    });
  });

  test("ошибка Zoom видна в событии и повторяется позже; доступ отозван — «отключён»", async () => {
    await scenario(async (tx) => {
      const a = await staff(tx, "Анна");
      await as(tx, a);
      await connect(tx, a);
      const id = await save(tx, null, base);
      const [c] = await claim(tx);
      await tx`select cal_zoom_finish(${c.event_id}, ${c.user_id}, ${c.dirty_at}::text::timestamptz, null, null, 'Лимит', 5)`;
      expect((await get(tx, id)).zoom).toMatchObject({ state: "error", error: "Лимит" });
      expect(await claim(tx)).toHaveLength(0);
      expect(await claim(tx, id)).toHaveLength(1);
      await tx`update cal_zoom_accounts set status = 'revoked' where user_id = ${a}`;
      expect((await get(tx, id)).zoom.state).toBe("disconnected");
      const [{ r }] = await tx`select cal_zoom_get() as r`;
      expect(r).toMatchObject({ email: "z@example.com", status: "revoked", upcoming: 0 });
      expect(JSON.stringify(r)).not.toContain("cipher");
    });
  });

  test("браузеру закрыты таблицы и серверные функции", async () => {
    await scenario(async (tx) => {
      const [r] = await tx`select
        has_table_privilege('authenticated', 'cal_zoom_accounts', 'select') as t,
        has_function_privilege('authenticated', 'cal_zoom_claim(integer,uuid)', 'execute') as c,
        has_function_privilege('authenticated', 'cal_zoom_token_lease(uuid)', 'execute') as l,
        has_function_privilege('anon', 'cal_zoom_get()', 'execute') as g,
        has_function_privilege('authenticated', 'cal_event_zoom(cal_events)', 'execute') as z`;
      expect(r).toEqual({ t: false, c: false, l: false, g: false, z: false });
    });
  });
});
