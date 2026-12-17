import { createRouter } from "@tanstack/react-router";

import { PageSkeleton } from "./components/skeletons";
import { createQueryClient } from "./lib/query";
import { rememberUrlFilters } from "./lib/remembered-filters";
import { routeTree } from "./routeTree.gen";

export const getRouter = () => {
  const queryClient = createQueryClient();

  const router = createRouter({
    routeTree,
    context: { queryClient },
    scrollRestoration: true,
    // Наведение (или касание) ссылки меню заранее грузит код раздела —
    // к клику он уже на месте. Данные страниц грузит React Query, лоадеров у
    // роутов нет, поэтому preload — это только чанк и дешёвый beforeLoad.
    defaultPreload: "intent",
    defaultPreloadStaleTime: 0,
    // Пока грузится код страницы — её собственный скелетон (pendingComponent
    // роута, components/page-skeletons.tsx); меню остаётся, оно в
    // layout-роуте. PageSkeleton — только запасной вариант для роута без
    // своего (тест routes/pending-skeletons.test.ts требует его у каждой
    // страницы). По умолчанию роутер ждёт секунду и всё это время держит
    // прежнюю страницу без признаков перехода. 100 мс (было 200): нажатие
    // отвечает сразу — на телефоне, где код раздела ещё мог не прийти,
    // прежняя страница не «висит»; меньше нельзя — guard каркаса на переходе
    // в другой раздел ждёт кадр (до 50 мс), и скелетон мелькал бы на каждом
    // переходе. Минимального времени показа нет (было 300 мс): страница
    // встаёт, как только пришёл её код, — раньше она ждала ещё до 300 мс
    // под скелетоном; скелетон той же раскладки, что страница с данными в
    // пути, поэтому смена не дёргается.
    defaultPendingComponent: PageSkeleton,
    defaultPendingMs: 100,
    defaultPendingMinMs: 0,
  });

  // Фильтры страниц в адресе помнятся между заходами (lib/remembered-filters.ts):
  // каждая открытая страница из списка запоминает свои.
  if (typeof window !== "undefined") {
    router.subscribe("onResolved", ({ toLocation }) => {
      rememberUrlFilters(toLocation.pathname, toLocation.search as Record<string, unknown>);
    });
  }

  return router;
};
