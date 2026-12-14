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
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const LIMIT_BYTES = 1_500_000;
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
