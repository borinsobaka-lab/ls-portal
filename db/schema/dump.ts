/**
 * «Текущая схема» — что сейчас в базе после всех миграций, одним местом.
 *
 * Миграции — это история: одна функция переписана в нескольких файлах, и
 * действующую версию приходилось искать по пометкам в CLAUDE.md. Этот
 * инструмент читает каталог собранной базы и пишет рядом:
 *
 * - functions.sql — действующее определение каждой функции схемы public;
 * - tables.sql — таблицы (колонки, ограничения, индексы, политики RLS,
 *   триггеры, права) и вью;
 * - api.json — краткий список для проверки кода портала
 *   (apps/admin/scripts/check-db-calls.ts): функции с аргументами и ролями,
 *   которым они выданы, таблицы и вью с колонками.
 *
 * Файлы собираются только отсюда, руками не правятся. Новая миграция —
 * пересобрать и закоммитить вместе с ней (по diff видно, что она меняет):
 *
 *   bash db/test/build-schema.sh postgres://…/base40_test
 *   bun db/schema/dump.ts postgres://…/base40_test          # записать
 *   bun db/schema/dump.ts postgres://…/base40_test --check  # сверить (CI)
 *
 * База — собранная `db/test/build-schema.sh` на Postgres 16 (как в CI):
 * текст определений зависит от версии Postgres.
 */
import { SQL } from "bun";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const HERE = import.meta.dir;

type Row = Record<string, unknown>;

const str = (v: unknown): string => (v == null ? "" : String(v));

async function dump(url: string) {
  const sql = new SQL(url);
  try {
    // Без расширений (pgcrypto и т. п.): их функции — не наша схема.
    const functions = (await sql`
      select p.oid::int as oid,
             p.proname as name,
             pg_get_function_identity_arguments(p.oid) as identity,
             pg_get_functiondef(p.oid) as def,
             pg_get_function_result(p.oid) as result,
             p.prosecdef as definer,
             p.pronargs::int as nargs,
             p.pronargdefaults::int as ndefaults,
             coalesce(p.proargnames, '{}') as argnames,
             coalesce(p.proargmodes::text[], '{}') as argmodes,
             (select coalesce(array_agg(r.rolname order by r.rolname), '{}')
                from pg_roles r
               where r.rolname in ('anon', 'authenticated', 'service_role')
                 and has_function_privilege(r.oid, p.oid, 'execute')) as roles
        from pg_proc p
        join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public'
         and p.prokind in ('f', 'p')
         and not exists (select 1 from pg_depend d
                          where d.objid = p.oid and d.deptype = 'e')
       order by p.proname, pg_get_function_identity_arguments(p.oid)
    `) as Row[];

    const relations = (await sql`
      select c.oid::int as oid, c.relname as name, c.relkind::text as kind,
             c.relrowsecurity as rls,
             case when c.relkind in ('v', 'm') then pg_get_viewdef(c.oid, true) end as viewdef,
             coalesce(array_to_string(c.reloptions, ', '), '') as options
        from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public'
         and c.relkind in ('r', 'p', 'v', 'm')
         and not exists (select 1 from pg_depend d
                          where d.objid = c.oid and d.deptype = 'e')
       order by c.relname
    `) as Row[];

    const columns = (await sql`
      select a.attrelid::int as rel, a.attname as name,
             format_type(a.atttypid, a.atttypmod) as type,
             a.attnotnull as notnull,
             pg_get_expr(d.adbin, d.adrelid) as def,
             a.attgenerated::text as generated,
             a.attidentity::text as identity
        from pg_attribute a
        join pg_class c on c.oid = a.attrelid
        join pg_namespace n on n.oid = c.relnamespace
        left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
       where n.nspname = 'public' and a.attnum > 0 and not a.attisdropped
         and c.relkind in ('r', 'p', 'v', 'm')
       order by a.attrelid, a.attnum
    `) as Row[];

    const constraints = (await sql`
      select con.conrelid::int as rel, con.conname as name,
             pg_get_constraintdef(con.oid, true) as def
        from pg_constraint con
        join pg_namespace n on n.oid = con.connamespace
       where n.nspname = 'public' and con.conrelid <> 0
       order by con.conrelid, con.conname
    `) as Row[];

    // Индексы ограничений (primary key, unique) уже видны в ограничениях.
    const indexes = (await sql`
      select i.indrelid::int as rel, pg_get_indexdef(i.indexrelid) as def
        from pg_index i
        join pg_class c on c.oid = i.indexrelid
        join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public'
         and not exists (select 1 from pg_constraint con where con.conindid = i.indexrelid)
       order by i.indrelid, c.relname
    `) as Row[];

    const policies = (await sql`
      select pol.polrelid::int as rel, pol.polname as name,
             pol.polcmd::text as cmd, pol.polpermissive as permissive,
             (select coalesce(array_agg(case when r = 0 then 'public' else r::regrole::text end
                                        order by 1), '{}')
                from unnest(pol.polroles) r) as roles,
             pg_get_expr(pol.polqual, pol.polrelid, true) as qual,
             pg_get_expr(pol.polwithcheck, pol.polrelid, true) as withcheck
        from pg_policy pol
        join pg_class c on c.oid = pol.polrelid
        join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public'
       order by pol.polrelid, pol.polname
    `) as Row[];

    const triggers = (await sql`
      select t.tgrelid::int as rel, pg_get_triggerdef(t.oid, true) as def
        from pg_trigger t
        join pg_class c on c.oid = t.tgrelid
        join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and not t.tgisinternal
       order by t.tgrelid, t.tgname
    `) as Row[];

    const grants = (await sql`
      select c.oid::int as rel, r.rolname as role,
             (select coalesce(array_agg(p order by p), '{}')
                from unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE']) p
               where has_table_privilege(r.oid, c.oid, p)) as privs,
             (select coalesce(array_agg(a.attname order by a.attnum), '{}')
                from pg_attribute a
               where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
                 and not has_table_privilege(r.oid, c.oid, 'SELECT')
                 and has_column_privilege(r.oid, c.oid, a.attnum, 'SELECT')) as select_columns
        from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
        cross join pg_roles r
       where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm')
         and r.rolname in ('anon', 'authenticated')
       order by c.oid, r.rolname
    `) as Row[];

    return { functions, relations, columns, constraints, indexes, policies, triggers, grants };
  } finally {
    await sql.close();
  }
}

type Catalog = Awaited<ReturnType<typeof dump>>;

const HEADER =
  "-- Собрано db/schema/dump.ts из базы после всех миграций. Руками не править:\n" +
  "-- изменение схемы — новая миграция, затем пересобрать (см. dump.ts).\n";

function byRel<T extends Row>(rows: T[]): Map<number, T[]> {
  const map = new Map<number, T[]>();
  for (const row of rows) {
    const key = Number(row.rel);
    const list = map.get(key);
    if (list) list.push(row);
    else map.set(key, [row]);
  }
  return map;
}

function renderFunctions(cat: Catalog): string {
  const parts = [HEADER];
  for (const f of cat.functions) {
    const roles = (f.roles as string[]).join(", ") || "—";
    parts.push(
      `-- ${str(f.name)}(${str(f.identity)}) — выдана: ${roles}\n${str(f.def).trimEnd()};\n`,
    );
  }
  return parts.join("\n");
}

function renderTables(cat: Catalog): string {
  const columns = byRel(cat.columns);
  const constraints = byRel(cat.constraints);
  const indexes = byRel(cat.indexes);
  const policies = byRel(cat.policies);
  const triggers = byRel(cat.triggers);
  const grants = byRel(cat.grants);
  const cmd: Record<string, string> = {
    r: "select",
    a: "insert",
    w: "update",
    d: "delete",
    "*": "all",
  };
  const parts = [HEADER];

  for (const rel of cat.relations) {
    const oid = Number(rel.oid);
    const isView = rel.kind === "v" || rel.kind === "m";
    const lines: string[] = [];
    lines.push(`-- ${"=".repeat(70)}`);
    lines.push(`-- ${isView ? "Вью" : "Таблица"} ${str(rel.name)}`);
    if (isView) {
      if (rel.options) lines.push(`-- настройки: ${str(rel.options)}`);
      lines.push(`create view ${str(rel.name)} as`);
      lines.push(str(rel.viewdef).trimEnd());
    } else {
      lines.push(`create table ${str(rel.name)} (`);
      const cols = (columns.get(oid) ?? []).map((c) => {
        let line = `  ${str(c.name)} ${str(c.type)}`;
        if (c.generated === "s") line += ` generated always as (${str(c.def)}) stored`;
        else if (c.identity === "a") line += " generated always as identity";
        else if (c.identity === "d") line += " generated by default as identity";
        else if (c.def != null) line += ` default ${str(c.def)}`;
        if (c.notnull) line += " not null";
        return line;
      });
      const cons = (constraints.get(oid) ?? []).map(
        (c) => `  constraint ${str(c.name)} ${str(c.def)}`,
      );
      lines.push([...cols, ...cons].join(",\n"));
      lines.push(");");
      for (const i of indexes.get(oid) ?? []) lines.push(`${str(i.def)};`);
      lines.push(`-- RLS: ${rel.rls ? "включена" : "ВЫКЛЮЧЕНА"}`);
      for (const p of policies.get(oid) ?? []) {
        let line = `create policy "${str(p.name)}" on ${str(rel.name)}`;
        if (!p.permissive) line += " as restrictive";
        line += ` for ${cmd[str(p.cmd)] ?? str(p.cmd)} to ${(p.roles as string[]).join(", ")}`;
        if (p.qual != null) line += `\n  using (${str(p.qual)})`;
        if (p.withcheck != null) line += `\n  with check (${str(p.withcheck)})`;
        lines.push(`${line};`);
      }
      for (const t of triggers.get(oid) ?? []) lines.push(`${str(t.def)};`);
    }
    for (const g of grants.get(oid) ?? []) {
      const privs = (g.privs as string[]).map((p) => p.toLowerCase());
      const cols = g.select_columns as string[];
      const what = [...privs];
      if (cols.length) what.push(`select (${cols.join(", ")})`);
      lines.push(`-- права ${str(g.role)}: ${what.join(", ") || "нет"}`);
    }
    parts.push(`${lines.join("\n")}\n`);
  }
  return parts.join("\n");
}

function renderApi(cat: Catalog): string {
  const columns = byRel(cat.columns);
  const functions: Record<string, unknown[]> = {};
  for (const f of cat.functions) {
    const names = f.argnames as string[];
    const modes = f.argmodes as string[];
    // Входные аргументы — первые pronargs из тех, чей режим не out / table.
    const inputs = names.filter((_, i) => !modes.length || ["i", "b", "v"].includes(modes[i]));
    const nargs = Number(f.nargs);
    const required = nargs - Number(f.ndefaults);
    const args = Array.from({ length: nargs }, (_, i) => ({
      name: inputs[i] ?? "",
      required: i < required,
    }));
    (functions[str(f.name)] ??= []).push({ args, roles: f.roles, definer: Boolean(f.definer) });
  }
  const tables: Record<string, { view: boolean; columns: string[] }> = {};
  for (const rel of cat.relations) {
    tables[str(rel.name)] = {
      view: rel.kind === "v" || rel.kind === "m",
      columns: (columns.get(Number(rel.oid)) ?? []).map((c) => str(c.name)),
    };
  }
  return `${JSON.stringify({ functions, tables }, null, 1)}\n`;
}

async function main() {
  const url = process.argv[2];
  const check = process.argv.includes("--check");
  if (!url) {
    console.error("Укажите адрес базы: bun db/schema/dump.ts postgres://… [--check]");
    process.exit(2);
  }
  const cat = await dump(url);
  const files: Record<string, string> = {
    "functions.sql": renderFunctions(cat),
    "tables.sql": renderTables(cat),
    "api.json": renderApi(cat),
  };
  const stale: string[] = [];
  for (const [name, text] of Object.entries(files)) {
    const path = join(HERE, name);
    if (check) {
      if (!existsSync(path) || readFileSync(path, "utf8") !== text) stale.push(name);
    } else {
      writeFileSync(path, text);
    }
  }
  if (check && stale.length) {
    console.error(
      `db/schema устарела (${stale.join(", ")}): пересоберите — bun db/schema/dump.ts <url> — и закоммитьте.`,
    );
    process.exit(1);
  }
  console.log(
    `${check ? "db/schema актуальна" : "db/schema записана"}: ${cat.functions.length} функций, ${cat.relations.length} таблиц и вью.`,
  );
}

await main();
