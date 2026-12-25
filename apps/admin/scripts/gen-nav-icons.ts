/**
 * Иконки бокового меню — Solar, вынутые из @solar-icons/react: Outline для
 * обычного пункта, BoldDuotone для активного.
 *
 * Пакет кладёт в каждую иконку все шесть начертаний: двадцать иконок меню
 * прибавляли к бандлу ~226 kB (51 kB gzip), из которых нужно два. Скрипт
 * рендерит нужные начертания в статичную разметку и пишет готовые
 * компоненты в src/components/nav-icons.tsx; сам пакет — только devDependency.
 *
 * Запуск: bun run scripts/gen-nav-icons.ts. Добавляя пункт меню — допиши
 * иконку в ICONS (имя как на solar-icons.vercel.app, путь — категория в пакете).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const ICONS: Record<string, string> = {
  Alarm: "time",
  Bag3: "shopping",
  Bell: "notifications",
  BellBing: "notifications",
  BillList: "money",
  Bolt: "ui",
  Bug: "it",
  Broom: "ui",
  Buildings2: "building",
  Book: "school",
  Book2: "school",
  BookBookmark: "school",
  Calendar: "time",
  CalendarAdd: "time",
  CalendarDate: "time",
  CalendarMinimalistic: "time",
  Card: "money",
  Case: "school",
  City: "building",
  Chart2: "business",
  ChartSquare: "business",
  ChatRoundDots: "messages",
  ChatRoundLine: "messages",
  CodeSquare: "it",
  ClipboardCheck: "notes",
  ClipboardList: "notes",
  ClipboardRemove: "notes",
  Cpu: "devices",
  Crown: "ui",
  CupStar: "ui",
  Diploma: "school",
  DocumentText: "notes",
  Documents: "notes",
  Dumbbell: "sports",
  DumbbellSmall: "sports",
  Fire: "nature",
  Flag: "ui",
  Folder: "folders",
  FolderOpen: "folders",
  Gift: "ui",
  GraphNewUp: "business",
  GraphUp: "business",
  HandHeart: "hands",
  HandShake: "hands",
  HashtagCircle: "it",
  Heart: "like",
  History: "time",
  HomeSmile: "ui",
  Letter: "messages",
  LinkRound: "text-formatting",
  Lightbulb: "devices",
  MapPoint: "map",
  MoneyBag: "money",
  Notebook: "notes",
  NotesMinimalistic: "notes",
  PhoneCallingRounded: "call",
  PieChart2: "business",
  Ranking: "sports",
  Refresh: "arrows",
  QuestionCircle: "ui",
  Rocket: "astronomy",
  Settings: "settings",
  ShieldCheck: "security",
  ShieldUser: "security",
  Smartphone: "devices",
  SquareAcademicCap: "school",
  Star: "like",
  StarShine: "like",
  Structure: "it",
  StarsMinimalistic: "astronomy",
  TagPrice: "money",
  Target: "ui",
  TicketSale: "money",
  DownloadMinimalistic: "arrows-action",
  UploadMinimalistic: "arrows-action",
  UserSpeakRounded: "users",
  UserId: "users",
  UsersGroupRounded: "users",
  WalletMoney: "money",
  Widget3: "settings",
  HamburgerMenu: "ui",
  Widget5: "settings",
  AddCircle: "ui",
  AddFolder: "folders",
  CalendarMark: "time",
  ChecklistMinimalistic: "list",
  Copy: "ui",
  Eye: "security",
  Filter: "ui",
  Plain: "messages",
  Repeat: "video",
  User: "users",
  UserCheckRounded: "users",
  UsersGroupTwoRounded: "users",
};

// HTML-атрибуты → JSX-пропсы (stroke-width → strokeWidth), пустые теги — самозакрывающиеся.
const toJsx = (markup: string) =>
  markup
    .replace(
      / ([a-z]+)-([a-z]+)=/g,
      (_, a: string, b: string) => ` ${a}${b[0].toUpperCase()}${b.slice(1)}=`,
    )
    .replace(/<(path|circle|rect|ellipse|line)([^>]*)><\/\1>/g, "<$1$2 />");

// Координаты в d="…" у Solar — до 5 знаков после запятой; в сетке 24×24
// сотые доли — это сотые доли пикселя, глазом не отличить, а файл (и чанк
// меню, который грузит каждая страница) худеет на треть.
const roundPaths = (markup: string) =>
  markup.replace(/ d="([^"]*)"/g, (_, d: string) => {
    const short = d.replace(/-?\d*\.\d+/g, (n) => {
      const r = Number(Number(n).toFixed(2)).toString();
      return r === "-0" ? "0" : r.replace(/^(-?)0\./, "$1.");
    });
    return ` d="${short}"`;
  });

const WEIGHTS = { outline: "Outline", active: "BoldDuotone" } as const;

const render = (Icon: Parameters<typeof createElement>[0], weight: string) => {
  const svg = renderToStaticMarkup(createElement(Icon, { weight }));
  const inner = svg.replace(/^<svg[^>]*>/, "").replace(/<\/svg>$/, "");
  return `<>\n      ${toJsx(roundPaths(inner)).replace(/></g, ">\n      <")}\n    </>`;
};

// Иконки рейки и меню разделов — с первой страницей (nav-icons.tsx),
// остальные (наборы иконок баз знаний и «Скриптов LS», меню задач, чатов,
// календаря) — отдельным чанком (nav-icons-more.tsx).
const SHELL_FILES = ["src/lib/nav-sections.ts", "src/components/app-sidebar.tsx"];
const shell = new Set(
  SHELL_FILES.flatMap((f) =>
    [
      ...readFileSync(f, "utf8").matchAll(
        /import\s*\{([^}]*)\}\s*from\s*"@\/components\/nav-icons"/g,
      ),
    ].flatMap((m) =>
      m[1]
        .split(",")
        .map((x) => x.trim().split(/\s+as\s+/)[0])
        .filter((x) => x && !x.startsWith("type ")),
    ),
  ),
);

const block = async (name: string, category: string) => {
  const mod = await import(`@solar-icons/react/ssr/${category}/${name}`);
  const variants = Object.entries(WEIGHTS)
    .map(([key, weight]) => `    ${key}: ${render(mod.default, weight)},`)
    .join("\n");
  return `export const ${name} = /* @__PURE__ */ navIcon("${name}", {\n${variants}\n});`;
};

const blocks: string[] = [];
const more: string[] = [];
for (const [name, category] of Object.entries(ICONS)) {
  (shell.has(name) ? blocks : more).push(await block(name, category));
}

for (const name of shell) if (!(name in ICONS)) throw new Error(`нет иконки ${name} в ICONS`);

const write = (file: string, about: string, list: string[]) =>
  writeFileSync(
    `src/components/${file}.tsx`,
    `/**
 * ${about}
 * Файл сгенерирован scripts/gen-nav-icons.ts — руками не править.
 */
import { navIcon } from "@/components/nav-icon";

${list.join("\n\n")}
`,
  );
write("nav-icons", "Иконки рейки и меню разделов: Solar — грузятся с первой страницей.", blocks);
write("nav-icons-more", "Остальные иконки Solar — отдельным чанком, вместе с разделами.", more);
// Иконки, которые есть только в выборе иконки папки чатов и проекта
// (lib/mark-icons.ts) — отдельным чанком: грузится, когда такую иконку
// показывают или открыли выбор.
const PICK: Record<string, string> = {
  Basketball: "sports",
  Bookmark: "school",
  Box: "ui",
  Calculator: "school",
  Camera: "video",
  CartLarge: "shopping",
  Clapperboard: "video",
  Compass: "map",
  Confetti: "ui",
  CupHot: "food",
  Delivery: "ui",
  Gallery: "video",
  Global: "map",
  HeartPulse: "medicine",
  Hourglass: "time",
  Inbox: "messages",
  Key: "security",
  Laptop: "devices",
  Layers: "tools",
  Leaf: "nature",
  Like: "like",
  LockKeyhole: "security",
  MagicStick: "ui",
  MedalRibbonStar: "like",
  MedicalKit: "medicine",
  Meditation: "sports",
  Microphone: "video",
  MusicNote: "video",
  PaintRoller: "tools",
  Palette: "tools",
  Printer: "devices",
  Routing2: "map",
  Running2: "sports",
  Safe2: "money",
  Shop: "shopping",
  SmileCircle: "faces",
  Stopwatch: "time",
  Stretching: "sports",
  Suitcase: "nature",
  Swimming: "sports",
  TShirt: "ui",
  Videocamera: "video",
};
const pick: string[] = [];
for (const [name, category] of Object.entries(PICK)) {
  if (name in ICONS) throw new Error(`${name} уже есть в ICONS — убрать из PICK`);
  pick.push(await block(name, category));
}
write("nav-icons-pick", "Иконки Solar для выбора иконки папки чатов и проекта.", pick);

// Залитые значки списка чатов (решение владельца 2026-12-24: тонкие контурные
// терялись) — одно начертание Bold, отдельным файлом у раздела «Чаты».
const SOLID: Record<string, string> = {
  BellOff: "notifications",
  Buildings2: "building",
  LockKeyhole: "security",
  Pin: "ui",
  UserSpeakRounded: "users",
  UsersGroupRounded: "users",
};
const solid: string[] = [];
for (const [name, category] of Object.entries(SOLID)) {
  const mod = await import(`@solar-icons/react/ssr/${category}/${name}`);
  solid.push(
    `export const ${name}Solid = /* @__PURE__ */ solidIcon(\n  "${name}Solid",\n  ${render(mod.default, "Bold")},\n);`,
  );
}
writeFileSync(
  "src/components/chats/solid-icons.tsx",
  `/**
 * Залитые значки списка чатов — Solar, начертание Bold.
 * Файл сгенерирован scripts/gen-nav-icons.ts — руками не править.
 */
import { solidIcon } from "@/components/nav-icon";

${solid.join("\n\n")}
`,
);
console.log(`иконок: ${blocks.length + more.length} (каркас ${blocks.length})`);
