import path from "node:path";
import { defineConfig } from "vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { nitro } from "nitro/vite";

// Что считать библиотекой для отдельных чанков (см. codeSplitting ниже).
// Пакеты TanStack Start сюда не входят: их входной модуль импортирует код
// приложения (router.tsx, routeTree), и группа утащила бы его за собой.
const isVendor = (id: string) => /node_modules/.test(id) && !/@tanstack[\\/][a-z-]*start/.test(id);

// Общий код приложения, нужный с первой загрузки (без файлов маршрутов —
// они остаются во входном файле).
const isAppCore = (id: string) =>
  /[\\/]src[\\/]/.test(id) &&
  !/node_modules|[\\/]src[\\/](routes[\\/]|routeTree|router\.|start\.)/.test(id);

export default defineConfig(({ command }) => ({
  server: { host: "::", port: 8080 },
  // Vite uses PostCSS in dev and Lightning CSS only at build; running Lightning
  // CSS in both keeps the dev preview identical to the built output.
  css: { transformer: "lightningcss" },
  resolve: {
    alias: [
      { find: "@", replacement: path.resolve(__dirname, "src") },
      // Набор иконок — Hugeicons, но имена в коде остались от lucide: у
      // Hugeicons своя номенклатура, а менять её пришлось бы и в вендоренных
      // components/ui/*. Шим отдаёт иконки Hugeicons под именами lucide.
      { find: /^lucide-react$/, replacement: path.resolve(__dirname, "src/lib/icons.ts") },
    ],
    dedupe: [
      "react",
      "react-dom",
      "react/jsx-runtime",
      "react/jsx-dev-runtime",
      "@tanstack/react-query",
      "@tanstack/query-core",
    ],
  },
  // Чанки браузерной сборки (2026-12-14) — чтобы после выкладки браузеры
  // качали только изменившееся. Имя файла — хэш содержимого, а в содержимом —
  // имена импортируемых файлов: изменился чанк — меняются имена всех, кто его
  // импортирует. По умолчанию общие модули (React, Supabase, роутер, общий
  // код) лежали во входном файле, его импортировали 214 чанков из 359, а
  // сам он меняется с каждой сборкой (в нём имена всех чанков страниц):
  // любая правка и любая «Версия портала» переименовывала 4,8 МБ из 7,4 МБ
  // — редактор базы знаний, графики, календарь качались заново. Теперь:
  // - mergeCommonChunks: false — общие модули не вливаются во входной файл;
  // - icons — иконки каркаса (меню, скелетоны); icons-more и nav-icons-more —
  //   остальные, грузятся вместе со страницами, где они есть;
  // - vendor-core / app-core — библиотеки и общий код приложения, нужные с
  //   первой загрузки ($initial); vendor — остальные библиотеки, по тому,
  //   каким страницам нужны (entriesAware: ленивое остаётся ленивым).
  // Итог: «Версия портала» или правка страницы — ~0,8 МБ новых файлов
  // (сами страницы), библиотеки остаются в кэше браузера. Чтобы так и
  // оставалось: номер версии общие чанки не импортируют
  // (lib/running-version.ts). Проверка — CLAUDE.md, «Быстродействие».
  environments: {
    client: {
      build: {
        rolldownOptions: {
          experimental: { chunkOptimization: { mergeCommonChunks: false } },
          output: {
            codeSplitting: {
              groups: [
                {
                  name: "icons",
                  test: /src[\\/](lib[\\/]icons[\\/](shell|icon)|components[\\/]nav-icons?)\.tsx$/,
                  priority: 4,
                },
                {
                  name: "icons-more",
                  test: /src[\\/]lib[\\/]icons[\\/]more\.tsx$/,
                  priority: 3,
                },
                {
                  name: "nav-icons-more",
                  test: /src[\\/]components[\\/]nav-icons-more\.tsx$/,
                  priority: 3,
                },
                { name: "vendor-core", test: isVendor, tags: ["$initial"], priority: 2 },
                { name: "app-core", test: isAppCore, tags: ["$initial"], priority: 2 },
                {
                  name: "vendor",
                  test: isVendor,
                  priority: 1,
                  entriesAware: true,
                  entriesAwareMergeThreshold: 4_000,
                },
              ],
            },
          },
        },
      },
    },
  },
  optimizeDeps: {
    include: [
      "react",
      "react-dom",
      "react-dom/client",
      "react/jsx-runtime",
      "react/jsx-dev-runtime",
    ],
    ignoreOutdatedRequests: true,
  },
  plugins: [
    tailwindcss(),
    tanstackStart({
      // Стандартные правила: модули *.server.* и @tanstack/react-start/server
      // в клиентский бандл не попадают — сборка падает. Свои client.files
      // здесь не задаём: они ЗАМЕНЯЮТ стандартный **/*.server.*, а не дополняют.
      importProtection: { behavior: "error" },
      // Redirect TanStack Start's bundled server entry to src/server.ts (our SSR error wrapper).
      server: { entry: "server" },
    }),
    // Nitro packages the SSR app as a standalone node-server bundle
    // (.output/server/index.mjs) — то, что запускает Dockerfile.
    // compressPublicAssets: рядом с каждым файлом /assets кладутся .br и .gz,
    // сервер отдаёт их по Accept-Encoding. Brotli жмёт JS на ~15–20% лучше
    // gzip, которым прокси Coolify сжимает ответы на лету.
    ...(command === "build"
      ? [
          nitro({
            preset: "node-server",
            compressPublicAssets: { gzip: true, brotli: true },
          }),
        ]
      : []),
    viteReact(),
  ],
}));
