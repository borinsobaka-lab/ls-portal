/**
 * Тесты звонка в Яндекс Телемосте (db/migrations/2026-12-26_y_calendar_telemost.sql):
 * кому можно выбрать, ссылка создаётся один раз и переживает перенос, серия,
 * переход между сервисами, ошибка и закрытые таблицы.
 * Запуск — как у db/calendar.test.ts. Каждый сценарий откатывается.
 */
import { SQL } from "bun";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

const url = process.env.TEST_SCHEMA_DATABASE_URL;
type Tx = SQL;
class Rollback extends Error {}
type Claim = { event_id: string; user_id: string };

describe.skipIf(!url)("календарь: Яндекс Телемост (база)", () => {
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
    tx`insert into cal_telemost_accounts (user_id, yandex_login, token_cipher, access_cipher, access_until, refresh_at)
       values (${uid}, 'y@example.com', 'x', 'x', now() + interval '1 year', now() + interval '90 days')`;
  const save = async (tx: Tx, id: string | null, p: Record<string, unknown>): Promise<string> =>
    (await tx`select cal_event_save(${id}::uuid, ${JSON.stringify(p)}::text::jsonb) as r`)[0].r;
  const get = async (tx: Tx, id: string) => (await tx`select cal_event_get(${id}, null) as r`)[0].r;
  const claim = async (tx: Tx, event: string | null = null): Promise<Claim[]> =>
    (await tx`select cal_telemost_claim(20, ${event}::uuid) as r`)[0].r;
  const link = (n: string) => `https://telemost.yandex.ru/j/${n}`;
  const finish = (tx: Tx, c: Claim, n: string) =>
    tx`select cal_telemost_finish(${c.event_id}, ${c.user_id}, ${n}, ${link(n)})`;
  const base = {
    title: "Планёрка",
    starts_at: "2027-02-01T10:00:00Z",
    ends_at: "2027-02-01T11:00:00Z",
    video: true,
    call_provider: "telemost",
  };

  test("выбирает только подключивший; ссылка одна и переживает перенос", async () => {
    await scenario(async (tx) => {
      const a = await staff(tx, "Анна");
      const b = await staff(tx, "Борис");
      await as(tx, a);
      expect(await failure(tx, () => save(tx, null, base))).toContain("cal_telemost_not_connected");
      await connect(tx, a);
      const id = await save(tx, null, { ...base, attendees: [b] });
      expect((await get(tx, id)).telemost.state).toBe("pending");
      const [c] = await claim(tx, id);
      expect(c).toEqual({ event_id: id, user_id: a });
      // Аренда: второй контейнер ту же ссылку не создаёт.
      expect(await claim(tx, id)).toHaveLength(0);
      await finish(tx, c, "1");
      await save(tx, id, { title: "Другое", ends_at: "2027-02-01T12:00:00Z" });
      expect(await claim(tx, id)).toHaveLength(0);
      const e = await get(tx, id);
      expect(e.zoom).toBeNull();
      expect(e.telemost).toMatchObject({ state: "ready", url: link("1") });
      await as(tx, b);
      const [{ r: join }] = await tx`select cal_event_call_join(${id}) as r`;
      expect(join).toMatchObject({ provider: "telemost", link: link("1"), needs_room: false });
    });
  });

  test("Google Календарь получает ссылку и сервис", async () => {
    await scenario(async (tx) => {
      const a = await staff(tx, "Анна");
      await as(tx, a);
      await connect(tx, a);
      const id = await save(tx, null, base);
      await finish(tx, (await claim(tx, id))[0], "1");
      await tx`insert into cal_google_accounts (user_id, token_cipher, export_enabled, export_personal)
               values (${a}, 'x', true, true)`;
      const [{ r }] = await tx`select cal_google_export_rows(${a}) as r`;
      expect(r.events[0]).toMatchObject({ call_provider: "telemost", call_url: link("1") });
    });
  });

  test("сменили сервис, выключили звонок, удалили событие", async () => {
    await scenario(async (tx) => {
      const a = await staff(tx, "Анна");
      await as(tx, a);
      await connect(tx, a);
      await tx`insert into cal_zoom_accounts (user_id, token_cipher) values (${a}, 'x')`;
      const id = await save(tx, null, { ...base, call_provider: "zoom" });
      await save(tx, id, { call_provider: "telemost" });
      expect((await get(tx, id)).zoom).toBeNull();
      expect(await tx`select 1 from cal_zoom_meetings where event_id = ${id}`).toHaveLength(0);
      const [c] = await claim(tx, id);
      await save(tx, id, { video: false });
      expect((await get(tx, id)).call_provider).toBe("meet");
      // Ссылку успели создать, а звонок уже выключен — она не прикрепляется.
      await finish(tx, c, "1");
      expect(await tx`select 1 from cal_telemost_meetings`).toHaveLength(0);
      await save(tx, id, { video: true, call_provider: "telemost" });
      const [again] = await claim(tx, id);
      await tx`select cal_event_delete(${id}, null)`;
      await finish(tx, again, "2");
      expect(await tx`select 1 from cal_telemost_meetings`).toHaveLength(0);
    });
  });

  test("комната портала убирается, когда звонок переводят в Телемост", async () => {
    await scenario(async (tx) => {
      const a = await staff(tx, "Анна");
      await as(tx, a);
      await connect(tx, a);
      const id = await save(tx, null, { ...base, call_provider: undefined });
      await tx`select cal_event_call_set_room(${id}, 'room1', 'https://k/room1')`;
      await save(tx, id, { call_provider: "telemost" });
      expect(await tx`select 1 from chat_call_room_purge where call_id = ${id}`).toHaveLength(1);
    });
  });

  test("серия — одна ссылка; изменённое повторение — по ней же", async () => {
    await scenario(async (tx) => {
      const a = await staff(tx, "Анна");
      await as(tx, a);
      await connect(tx, a);
      const id = await save(tx, null, { ...base, rrule: { freq: "daily" } });
      await finish(tx, (await claim(tx, id))[0], "9");
      const [{ r: one }] = await tx`select cal_event_occurrence_save(${id}, '2027-02-03T10:00:00Z',
        '{"title":"Особая"}'::jsonb) as r`;
      expect(await claim(tx, one)).toHaveLength(0);
      expect((await get(tx, one)).telemost.url).toBe(link("9"));
      // Серию перевели на LadyFitPro — повторению нужна своя ссылка.
      await save(tx, id, { call_provider: "meet" });
      expect((await claim(tx, one)).map((x) => x.event_id)).toEqual([one]);
    });
  });

  test("ошибка видна в событии и повторяется позже; доступ отозван — «отключён»", async () => {
    await scenario(async (tx) => {
      const a = await staff(tx, "Анна");
      await as(tx, a);
      await connect(tx, a);
      const id = await save(tx, null, base);
      const [c] = await claim(tx, id);
      await tx`select cal_telemost_finish(${c.event_id}, ${c.user_id}, null, null, 'Лимит', 5)`;
      expect((await get(tx, id)).telemost).toMatchObject({ state: "error", error: "Лимит" });
      expect((await claim(tx)).filter((x) => x.event_id === id)).toHaveLength(0);
      expect(await claim(tx, id)).toHaveLength(1);
      await tx`update cal_telemost_accounts set status = 'revoked' where user_id = ${a}`;
      expect((await get(tx, id)).telemost.state).toBe("disconnected");
      const [{ r }] = await tx`select cal_telemost_get() as r`;
      expect(r).toMatchObject({ email: "y@example.com", status: "revoked", upcoming: 0 });
      expect(JSON.stringify(r)).not.toContain("cipher");
    });
  });

  test("браузеру закрыты таблицы и серверные функции", async () => {
    await scenario(async (tx) => {
      const [r] = await tx`select
        has_table_privilege('authenticated', 'cal_telemost_accounts', 'select') as t,
        has_table_privilege('authenticated', 'cal_telemost_meetings', 'select') as m,
        has_function_privilege('authenticated', 'cal_telemost_claim(integer,uuid)', 'execute') as c,
        has_function_privilege('authenticated', 'cal_telemost_token_lease(uuid)', 'execute') as l,
        has_function_privilege('anon', 'cal_telemost_get()', 'execute') as g,
        has_function_privilege('authenticated', 'cal_event_telemost(cal_events)', 'execute') as z`;
      expect(r).toEqual({ t: false, m: false, c: false, l: false, g: false, z: false });
    });
  });
});
