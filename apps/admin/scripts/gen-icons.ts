import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import * as hg from "@hugeicons/core-free-icons";

const walk = (d: string): string[] =>
  readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(`${d}/${e.name}`) : /\.tsx?$/.test(e.name) ? [`${d}/${e.name}`] : [],
  );

// Редактор базы знаний (@blocknote/shadcn) тоже импортирует lucide-react —
// alias подменяет и его импорты, поэтому его иконки нужны в шиме.
const VENDOR = ["node_modules/@blocknote/shadcn/dist/blocknote-shadcn.js"];

// Каркас портала и скелетоны — их иконки грузятся с первой страницей
// (src/lib/icons/shell.tsx); остальные — отдельным чанком (more.tsx), когда
// открыта страница, где они есть. Группы чанков — vite.config.ts.
const SHELL =
  /src\/components\/(ui\/|skeletons|page-skeletons|preview-mark|bug-report\.|update-banner|admin-shell|app-sidebar|sidebar-nav|mobile-|rail-|theme-|data-pagination|table-toolbar)|src\/lib\//;

const used = new Set<string>();
const shell = new Set<string>();
for (const f of [...walk("src"), ...VENDOR]) {
  if (f.includes("src/lib/icons")) continue;
  for (const m of readFileSync(f, "utf8").matchAll(/import\s*\{([^}]*)\}\s*from\s*"lucide-react"/g))
    for (const raw of m[1].split(","))
      if (raw.trim()) {
        const name = raw
          .trim()
          .split(/\s+as\s+/)[0]
          .trim();
        used.add(name);
        if (SHELL.test(f)) shell.add(name);
      }
}

// Hugeicons отдаёт псевдонимы под именами lucide, но не для всех и не всегда
// удачные — эти подобраны глазами по сетке всех кандидатов.
const MANUAL: Record<string, string> = {
  AlertTriangle: "Alert02Icon", // псевдоним AlertTriangle — кружок, а не треугольник
  Ban: "BanIcon", // псевдонима под именем lucide нет; знак «отменено» в расписании
  BarChart3: "BarChart",
  Cat: "CatIcon",
  // Вид графика на дашборде: псевдонимы ChartColumn/ChartArea — не те фигуры,
  // берём одно семейство «оси + фигура».
  ChartArea: "ChartAreaIcon",
  ChartColumn: "ChartColumnIcon",
  ChartLine: "ChartLineIcon",
  CheckCircle2: "CheckCircle",
  ChevronsUpDown: "UnfoldMoreIcon", // псевдоним — стрелки ↑↓, нужен «раскрыть»
  FileSpreadsheet: "FileSpreadsheetIcon", // выгрузки 1С в «Аналитике»; псевдонима нет
  FolderInput: "FolderTransferIcon", // «Переместить…» в базе знаний; псевдонима нет
  GripVertical: "DragDropVerticalIcon", // псевдоним — рука, нужны точки-ручка
  Heart: "FavouriteIcon", // раздел «Символы» в окне эмодзи; псевдонима нет
  HelpCircle: "HelpCircleIcon", // псевдонима под именем lucide нет
  Loader2: "LoaderCircle",
  // Полный экран расписания: псевдонимы Maximize/Minimize — не те фигуры,
  // нужны стрелки наружу и внутрь.
  Maximize: "ArrowExpandIcon",
  Minimize: "ArrowShrinkIcon",
  Pencil: "PencilEdit02Icon", // псевдоним — карандаш остриём вниз, читался как вилка
  RefreshCwOff: "RefreshCwOffIcon", // псевдоним не перечёркнут, не отличить от RefreshCw
  Send: "SentIcon", // псевдоним — конверт, для кнопки отправки нужен самолётик
  UserArrowLeftRight: "UserArrowLeftRightIcon", // «Переоформить» абонемент; в lucide такой нет
  UserPen: "UserEdit01Icon", // «Поменять администратора» в «Абонементах»; псевдонима нет
  Vk: "VkIcon", // «VK Видео» в меню «/» базы знаний; в lucide такой нет
};

// Индекс пакета — один файл на все иконки: что из него взято, попадает в один
// чанк, и «остальные» снова грузились бы с первой страницей. Поэтому —
// файл каждой иконки (псевдоним указывает на ту же картинку).
const FILES = new Map<unknown, string>();
for (const f of readdirSync("node_modules/@hugeicons/core-free-icons/dist/esm")) {
  const name = f.replace(/\.js$/, "");
  if (f.endsWith("Icon.js") && name in hg) FILES.set(hg[name as keyof typeof hg], name);
}

const rows = [...used].sort().map((name) => {
  const source = MANUAL[name] ?? name;
  if (!(source in hg)) throw new Error(`нет иконки для ${name} (искали ${source})`);
  const file = FILES.get(hg[source as keyof typeof hg]);
  if (!file) throw new Error(`нет файла иконки ${source}`);
  return { name, file, manual: !!MANUAL[name] };
});

const write = (file: string, about: string, list: typeof rows) =>
  writeFileSync(
    `src/lib/icons/${file}.tsx`,
    `/**
 * ${about}
 * Файл сгенерирован scripts/gen-icons.ts — руками не править.
 */
${list.map((r) => `import ${r.name}Art from "@hugeicons/core-free-icons/${r.file}";`).join("\n")}

import { icon } from "./icon";

${list.map((r) => `export const ${r.name} = /* @__PURE__ */ icon(${r.name}Art, "${r.name}");`).join("\n")}
`,
  );

const inShell = rows.filter((r) => shell.has(r.name));
const more = rows.filter((r) => !shell.has(r.name));
write("shell", "Иконки каркаса портала и скелетонов — грузятся с первой страницей.", inShell);
write("more", "Остальные иконки — отдельным чанком, вместе со страницами.", more);

console.log(
  `иконок: ${rows.length} (каркас ${inShell.length}), подобрано вручную: ${rows.filter((r) => r.manual).length}`,
);
