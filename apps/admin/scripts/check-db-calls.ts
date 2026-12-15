/**
 * Сверяет обращения портала к базе со схемой (db/schema/api.json, её
 * собирает db/schema/dump.ts из базы после всех миграций).
 *
 * Ловит до выкладки то, что иначе видно только пользователю на странице:
 * - вызвана функция базы, которой нет (опечатка, удалена, не та миграция);
 * - переданы аргументы, которых у функции нет, или не передан обязательный;
 * - браузер зовёт функцию, выданную только серверу (service_role);
 * - запрос к таблице или вью, которой нет.
 *
 * Смотрит вызовы `….rpc("имя", {…})` и обёртки с «rpc» в имени
 * (`taskRpc`, `accessRpc`…), а также `.from("таблица")`. Имя, собранное в
 * переменной, проверить нельзя — такие вызовы пропускаются.
 *
 *   bun run check:db   (из apps/admin)
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

type FnOverload = { args: { name: string; required: boolean }[]; roles: string[] };
type Api = {
  functions: Record<string, FnOverload[]>;
  tables: Record<string, { view: boolean; columns: string[] }>;
};

const ROOT = join(import.meta.dir, "..");
const SRC = join(ROOT, "src");
const api = JSON.parse(
  readFileSync(join(ROOT, "..", "..", "db", "schema", "api.json"), "utf8"),
) as Api;

/**
 * Код, который выполняется только на сервере и может ходить в базу
 * сервис-ключом: ему доступны и функции «только service_role».
 */
function isServerFile(path: string): boolean {
  return (
    /\.server\.tsx?$/.test(path) ||
    /\.functions\.ts$/.test(path) ||
    path.includes("/server/") ||
    path.includes("/routes/api/") ||
    // Обработка 1С — отдельный процесс сервера (Dockerfile кладёт его в /app/onec).
    path.endsWith("/analytics/onec/worker.ts") ||
    path.endsWith("/src/server.ts")
  );
}

/**
 * Известные расхождения — разделы клуба, скрытые на первом этапе
 * (`lib/launch.ts`). Старые db/*.sql на пустой базе встают не полностью
 * (порядок между ними не записан — db/bootstrap.ts), и этих объектов в базе
 * копии нет. Перед возвратом разделов (`VITE_SHOW_CLUBS=true`) — исправить
 * новой миграцией и убрать строку отсюда. Новое сюда не добавлять.
 */
const KNOWN: Record<string, string> = {
  "table:bookings_log_full": "вью «Истории записей» не создаётся: db/bookings_log_full_reason.sql",
  "args:cancel_schedule_booking_admin": "версия с причиной отмены — db/booking_hygiene.sql",
};
const knownHit = new Set<string>();

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) && !name.endsWith(".gen.ts"))
      out.push(path);
  }
  return out;
}

function calleeName(expr: ts.Expression): string | null {
  if (ts.isIdentifier(expr)) return expr.text;
  if (ts.isPropertyAccessExpression(expr)) return expr.name.text;
  return null;
}

/** Ключи литерала объекта; null — есть spread или вычисляемый ключ. */
function literalKeys(node: ts.Expression): string[] | null {
  if (!ts.isObjectLiteralExpression(node)) return null;
  const keys: string[] = [];
  for (const prop of node.properties) {
    if (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) {
      const name = prop.name;
      if (ts.isIdentifier(name) || ts.isStringLiteral(name)) keys.push(name.text);
      else return null;
    } else {
      return null;
    }
  }
  return keys;
}

const problems: string[] = [];
let rpcCalls = 0;
let tableCalls = 0;

function checkRpc(file: string, line: number, name: string, keys: string[] | null) {
  rpcCalls += 1;
  const where = `${relative(ROOT, file)}:${line}`;
  const overloads = api.functions[name];
  if (!overloads) {
    problems.push(`${where} — функции ${name} нет в базе`);
    return;
  }
  if (!isServerFile(file)) {
    const open = overloads.some(
      (o) => o.roles.includes("authenticated") || o.roles.includes("anon"),
    );
    if (!open) problems.push(`${where} — ${name} выдана только серверу, а вызывается из браузера`);
  }
  if (!keys) return;
  const fits = overloads.some((o) => {
    const names = new Set(o.args.map((a) => a.name));
    return (
      keys.every((k) => names.has(k)) && o.args.every((a) => !a.required || keys.includes(a.name))
    );
  });
  if (fits) return;
  if (KNOWN[`args:${name}`]) {
    knownHit.add(`args:${name}`);
    return;
  }
  const want = overloads
    .map((o) => `(${o.args.map((a) => (a.required ? a.name : `${a.name}?`)).join(", ")})`)
    .join(" или ");
  problems.push(`${where} — ${name}: переданы {${keys.join(", ")}}, у функции ${want}`);
}

function visit(file: string, source: ts.SourceFile, node: ts.Node) {
  if (ts.isCallExpression(node)) {
    const name = calleeName(node.expression);
    const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    if (name && /rpc/i.test(name)) {
      const index = node.arguments.findIndex(
        (a) => ts.isStringLiteral(a) || ts.isNoSubstitutionTemplateLiteral(a),
      );
      if (index >= 0) {
        const fn = (node.arguments[index] as ts.StringLiteral).text;
        if (/^[a-z_][a-z0-9_]*$/.test(fn)) {
          const next = node.arguments[index + 1];
          checkRpc(file, line, fn, next ? literalKeys(next) : []);
        }
      }
    } else if (
      name === "from" &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.arguments.length === 1 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      const target = node.expression.expression;
      const targetText = target.getText(source);
      // Storage (`.storage.from("бакет")`) и не Supabase (`Array.from`, Buffer…).
      const isStorage = /storage\s*$/.test(targetText) || /storage/i.test(targetText);
      const isDb = /supabase|admin|client|db\b|sb\b/i.test(targetText);
      if (!isStorage && isDb) {
        tableCalls += 1;
        const table = node.arguments[0].text;
        if (!api.tables[table] && KNOWN[`table:${table}`]) knownHit.add(`table:${table}`);
        else if (!api.tables[table])
          problems.push(`${relative(ROOT, file)}:${line} — таблицы или вью ${table} нет в базе`);
      }
    }
  }
  ts.forEachChild(node, (child) => visit(file, source, child));
}

for (const file of walk(SRC)) {
  const text = readFileSync(file, "utf8");
  if (!/rpc|\.from\(/i.test(text)) continue;
  const source = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    false,
    file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  visit(file, source, source);
}

if (problems.length) {
  console.error(`Обращения к базе не сходятся со схемой (${problems.length}):`);
  for (const p of problems) console.error(`  ${p}`);
  console.error(
    "\nСхема — db/schema/api.json. Если менялись миграции, пересоберите её: bun db/schema/dump.ts <url>.",
  );
  process.exit(1);
}
for (const key of Object.keys(KNOWN)) {
  if (!knownHit.has(key)) {
    console.error(`Расхождение «${key}» больше не встречается — уберите его из KNOWN.`);
    process.exit(1);
  }
}
for (const key of knownHit)
  console.log(`Известное расхождение (скрытый раздел): ${key} — ${KNOWN[key]}`);
console.log(
  `Обращения к базе сходятся со схемой: ${rpcCalls} вызовов функций, ${tableCalls} запросов к таблицам.`,
);
