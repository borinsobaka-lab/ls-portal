/**
 * Проверка чанков браузерной сборки: сколько файлов переименует следующая
 * выкладка. Запуск после `bun run build`: `bun run check:chunks`.
 *
 * Имя чанка — хэш содержимого, в содержимом — имена импортируемых чанков.
 * Входной файл меняется с каждой сборкой, значит с ней меняются и все, кто
 * его импортирует (прямо или через другие чанки), — их браузеры качают
 * заново. Библиотеки и общий код должны оставаться в стороне
 * (vite.config.ts, codeSplitting). Порог — с запасом к текущим ~0,8 МБ;
 * до разделения было 4,8 МБ.
 *
 * Второе — вес первой загрузки: входной файл и всё, что он импортирует сразу
 * (сейчас 1,2 МБ до сжатия; было 1,6 МБ). Растёт, когда лёгкий модуль —
 * файл маршрута вне компонента (`validateSearch`), скелетон — импортирует
 * тяжёлый: расчёты отчёта, редактор, все иконки.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const LIMIT_BYTES = 1_500_000;
const FIRST_LOAD_LIMIT_BYTES = 1_300_000;
const dir = join(import.meta.dir, "../.output/public/assets");

const files = readdirSync(dir).filter((f) => f.endsWith(".js"));
const code = new Map(files.map((f) => [f, readFileSync(join(dir, f), "utf8")]));
const size = (f: string) => code.get(f)?.length ?? 0;

// Входной файл — тот, где лежит таблица ленивых чанков всех маршрутов.
const entry = files
  .filter((f) => f.startsWith("index-") && code.get(f)?.includes("__vite__mapDeps"))
  .sort((a, b) => size(b) - size(a))[0];
if (!entry) throw new Error("Входной файл сборки не найден — сначала bun run build");

const renamed = new Set([entry]);
for (let grew = true; grew; ) {
  grew = false;
  for (const f of files) {
    if (renamed.has(f)) continue;
    const text = code.get(f) ?? "";
    if ([...renamed].some((r) => text.includes(r))) {
      renamed.add(f);
      grew = true;
    }
  }
}

const total = files.reduce((sum, f) => sum + size(f), 0);
const bytes = [...renamed].reduce((sum, f) => sum + size(f), 0);
const mb = (n: number) => (n / 1_000_000).toFixed(2);
console.log(
  `Каждая выкладка переименует ${renamed.size} из ${files.length} чанков: ${mb(bytes)} МБ из ${mb(total)} МБ`,
);

const heavy = [...renamed].filter((f) => /^(vendor|icons|app-core)/.test(f));
if (heavy.length > 0 || bytes > LIMIT_BYTES) {
  console.error(
    heavy.length > 0
      ? `Общие чанки зависят от входного файла: ${heavy.join(", ")}`
      : `Больше порога ${mb(LIMIT_BYTES)} МБ`,
  );
  console.error("Смотри vite.config.ts (codeSplitting) и lib/running-version.ts");
  process.exit(1);
}

const first = new Set([entry]);
for (const f of first)
  for (const m of (code.get(f) ?? "").matchAll(/(?:from|import)\s*["'`]\.\/([^"'`]+\.js)["'`]/g))
    if (code.has(m[1])) first.add(m[1]);
const firstBytes = [...first].reduce((sum, f) => sum + size(f), 0);
console.log(`Первая загрузка: ${first.size} файлов, ${mb(firstBytes)} МБ до сжатия`);
if (firstBytes > FIRST_LOAD_LIMIT_BYTES) {
  console.error(`Больше порога ${mb(FIRST_LOAD_LIMIT_BYTES)} МБ: ${[...first].join(", ")}`);
  console.error("Смотри CLAUDE.md, «Быстродействие» — «Первая загрузка»");
  process.exit(1);
}
