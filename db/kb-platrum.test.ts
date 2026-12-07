/**
 * Тесты поиска ссылок на Platrum (db/migrations/2026-12-07_kb_platrum_refs.sql):
 * kb_platrum_docs отдаёт статьи, черновики и шаблоны со ссылками на Platrum,
 * только администратору баз знаний; после правки документа редактором
 * (политики прежние) документ из списка уходит.
 *
 * Нужна база с полной схемой — как для db/knowledge-base.test.ts:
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

const LINK = "![](https://ladystretchstudio.platrum.ru/file/get?id=8300cbe3#0 =13x13) Травмы";
const doc = (t: string) => [{ id: "a", type: "paragraph", props: {}, content: [{ type: "text", text: t, styles: {} }], children: [] }];

describe.skipIf(!url)("картинки из Platrum (база)", () => {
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

  async function user(tx: Tx, rights: string[] | null): Promise<string> {
    await tx`set local session_replication_role = replica`;
    const [{ id }] =
      await tx`insert into auth.users (email) values (${`u-${crypto.randomUUID()}@example.com`}) returning id`;
    if (rights) {
      await tx`insert into access_user_rights (user_id, portal, rights) values (${id}, true, ${rights}::text[])`;
    }
    await tx`set local session_replication_role = origin`;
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

  async function setup(tx: Tx) {
    const [{ id: b }] = await tx`insert into kb_bases (title, rail_title) values ('Lady Jump', 'LJ') returning id`;
    const article = async (title: string, text: string) => {
      const [{ id }] = await tx`
        insert into kb_nodes (base_id, kind, title, status, content)
        values (${b}, 'article', ${title}, 'published', ${JSON.stringify(doc(text))}::text::jsonb)
        returning id`;
      return id as string;
    };
    const withLink = await article("Опросный лист", LINK);
    await article("Обычная", "Без картинок");
    const drafted = await article("С черновиком", "Чисто");
    await tx`insert into kb_drafts (node_id, base_id, content) values (${drafted}, ${b}, ${JSON.stringify(doc(LINK))}::text::jsonb)`;
    const [{ id: tpl }] = await tx`
      insert into kb_templates (title, content) values ('Шаблон', ${JSON.stringify(doc(LINK))}::text::jsonb) returning id`;
    return { b, withLink, drafted, tpl };
  }

  test("находит статьи, черновики и шаблоны со ссылками; правка убирает из списка", () =>
    scenario(async (tx) => {
      const t = await setup(tx);
      const admin = await user(tx, ["kb.admin"]);
      await as(tx, admin);
      const rows = (await tx`select kind, id, base_id, title from kb_platrum_docs() order by kind`) as Row[];
      expect(rows.map((r) => `${r.kind}:${r.title}`)).toEqual([
        "draft:С черновиком",
        "node:Опросный лист",
        "template:Шаблон",
      ]);
      expect(rows.find((r) => r.kind === "node")?.base_id).toBe(t.b);

      await tx`update kb_nodes set content = ${JSON.stringify(doc("☐ Травмы"))}::text::jsonb where id = ${t.withLink}`;
      const [{ text }] = await tx`select content_text as text from kb_nodes where id = ${t.withLink}`;
      expect(text).toContain("☐ Травмы");
      const left = (await tx`select kind from kb_platrum_docs() order by kind`) as Row[];
      expect(left.map((r) => r.kind)).toEqual(["draft", "template"]);
    }));

  test("не администратору баз знаний — отказ", () =>
    scenario(async (tx) => {
      await setup(tx);
      const other = await user(tx, ["portal.admin"]);
      await as(tx, other);
      expect(await failure(tx, () => tx`select * from kb_platrum_docs()`)).toContain("kb_forbidden");
      await asServer(tx);
      const anon = await user(tx, null);
      await as(tx, anon);
      expect(await failure(tx, () => tx`select * from kb_platrum_docs()`)).toContain("kb_forbidden");
    }));
});
