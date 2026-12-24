import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  Link,
  createRootRouteWithContext,
  useRouter,
  HeadContent,
  Scripts,
} from "@tanstack/react-router";
import { useEffect, type ReactNode } from "react";

import { stopInputZoom } from "@/hooks/use-keyboard-viewport";
import appCss from "../styles.css?url";
import { Toaster } from "@/components/ui/sonner";
import { toast } from "sonner";
import { installErrorSound } from "@/lib/sounds";
import { Button } from "@/components/ui/button";
import { UpdateBanner } from "@/components/update-banner";
import { isStaleChunkError } from "@/lib/update-check";
import { authChange, pauseQueriesSignedOut, resetQueriesForUser, setSignedIn } from "@/lib/query";
import { AUTH_GATE_BOOT } from "@/lib/auth-gate";
import { KB_THEME_BOOT } from "@/lib/kb/theme";
import { supabase } from "@/integrations/supabase/client";
import { StandBadge } from "@/components/stand-badge";
import { PORTAL_NAME, PORTAL_TITLE } from "@/lib/brand";
import { ADMIN_VERSION } from "@/lib/app-version";
import { setRunningVersion } from "@/lib/running-version";
import { reportError, startTelemetry } from "@/lib/telemetry/boot";

// Номер версии — компонентам каркаса (lib/running-version.ts): до первой
// отрисовки, и на сервере, и в браузере.
setRunningVersion(ADMIN_VERSION);

function NotFoundComponent() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <p className="text-sm font-medium text-muted-foreground tabular-nums">Ошибка 404</p>
        <h1 className="mt-2 text-xl font-semibold text-foreground">Страница не найдена</h1>
        <p className="mt-2 text-sm text-muted-foreground">Такой страницы нет или она переехала.</p>
        <div className="mt-6">
          <Button asChild>
            <Link to="/">На главную</Link>
          </Button>
        </div>
      </div>
    </div>
  );
}

function ErrorComponent({ error, reset }: { error: Error; reset: () => void }) {
  const router = useRouter();
  useEffect(() => {
    console.error(error);
    // В «Скорость и ошибки» (кусок прежней сборки там ошибкой не считается).
    reportError(error);
  }, [error]);

  // Кусок прежней сборки уже удалён с сервера — помогает только перезагрузка.
  if (isStaleChunkError(error)) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background px-4">
        <div className="max-w-md text-center">
          <h1 className="text-xl font-semibold text-foreground">Вышла новая версия портала</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Обновите страницу — откроется новая версия.
          </p>
          <div className="mt-6">
            <Button onClick={() => window.location.reload()}>Обновить</Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-xl font-semibold text-foreground">Страница не загрузилась</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Что-то пошло не так. Попробуйте ещё раз или вернитесь на главную.
        </p>
        {/* Текст ошибки — его можно прислать через «Сообщить об ошибке». */}
        {error?.message && (
          <details className="mt-4 text-left text-xs text-muted-foreground">
            <summary className="cursor-pointer text-center">Подробности</summary>
            <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-2">
              {error.message}
            </pre>
          </details>
        )}
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <Button
            onClick={() => {
              router.invalidate();
              reset();
            }}
          >
            Повторить
          </Button>
          <Button variant="outline" asChild>
            <a href="/">На главную</a>
          </Button>
        </div>
      </div>
    </div>
  );
}

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      // interactive-widget: Chrome на Android при открытой клавиатуре ужимает
      // страницу, и шторка диалога с кнопками встаёт над клавиатурой, а не под ней.
      // viewport-fit=cover: страница рисуется и под системной полосой навигации
      // внизу (Android, «полоска» iPhone) — она в цвет подложки разделов, а не
      // тёмная (решение владельца 2026-12-17). Всё прижатое к низу отступает
      // на env(safe-area-inset-bottom): нижняя панель, поле чата, шторки.
      {
        name: "viewport",
        content:
          "width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content",
      },
      { title: PORTAL_TITLE },
      { name: "description", content: `${PORTAL_TITLE}: база знаний и Академия.` },
      { property: "og:title", content: PORTAL_TITLE },
      { property: "og:description", content: `${PORTAL_TITLE}: база знаний и Академия.` },
      { property: "og:type", content: "website" },
      // Им браузеры красят строку состояния на телефоне — в цвет серой шапки
      // (--mobile-header в styles.css; решение владельца 2026-12-19).
      { name: "theme-color", content: "#E3E5E9" },
      // Установка на телефон и ноутбук (PWA): манифест + public/sw.js. Для
      // iPhone — свои мета-теги: Safari берёт имя и иконку отсюда, а не из манифеста.
      { name: "mobile-web-app-capable", content: "yes" },
      { name: "apple-mobile-web-app-capable", content: "yes" },
      { name: "apple-mobile-web-app-title", content: PORTAL_NAME },
      { name: "apple-mobile-web-app-status-bar-style", content: "default" },
    ],
    links: [
      {
        rel: "stylesheet",
        href: appCss,
      },
      // Фавикон — логотип LadyFitPro «LFP» со скруглёнными углами, один на весь
      // портал (решение владельца 2026-11-08; раньше — белая «A» со свечением,
      // гимнастка в шпагате, круг по формату клуба). png 32/180 — вкладка и HiDPI, ico — фолбэк (часть
      // браузеров дёргает /favicon.ico напрямую, минуя разметку). ?v= —
      // сбросить закэшированную браузерами прежнюю иконку.
      { rel: "icon", type: "image/png", sizes: "32x32", href: "/favicon-32.png?v=7" },
      { rel: "icon", type: "image/png", sizes: "180x180", href: "/apple-touch-icon.png?v=7" },
      { rel: "icon", href: "/favicon.ico?v=7", sizes: "any" },
      { rel: "apple-touch-icon", href: "/apple-touch-icon.png?v=7" },
      { rel: "manifest", href: "/manifest.webmanifest" },
    ],
  }),
  shellComponent: RootShell,
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
  errorComponent: ErrorComponent,
});

function RootShell({ children }: { children: ReactNode }) {
  return (
    // Класс темы базы знаний ставит скрипт до гидратации (KB_THEME_BOOT).
    <html lang="ru" suppressHydrationWarning>
      <head>
        {/* Не вошёл — сразу окно входа, без мелькнувшего каркаса портала. */}
        <script dangerouslySetInnerHTML={{ __html: AUTH_GATE_BOOT }} />
        <script dangerouslySetInnerHTML={{ __html: KB_THEME_BOOT }} />
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}

function RootComponent() {
  const { queryClient } = Route.useRouteContext();
  const router = useRouter();

  // Свой сбор ошибок и замеров скорости («Управление» → «Скорость и
  // ошибки»): здесь — только слушатели ошибок, сам сборщик грузится в простое.
  useEffect(() => startTelemetry(router), [router]);
  useEffect(stopInputZoom, []);

  // Звук ошибки — у каждого toast.error портала (lib/sounds.ts).
  useEffect(() => installErrorSound(toast), []);

  // Service worker — только в прод-сборке: в дев-режиме он перехватывал бы
  // переходы и мешал HMR. Сбой регистрации не ломает админку, лишь отключает
  // установку как приложения.
  useEffect(() => {
    if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js").catch((error) => {
      console.warn("[pwa] service worker не зарегистрирован", error);
    });
  }, []);

  // Сменился вошедший человек (выход, вход, другой сотрудник) — кэш запросов
  // целиком в мусор. Иначе «Выход» оставлял пустой список клубов: меню ещё
  // на экране перезапрашивает студии уже без сессии, получает [] и держит
  // его (staleTime: Infinity) — после входа клубов нет до перезагрузки.
  // Сверяем id, а не событие: SIGNED_IN приходит и при возврате во вкладку.
  //
  // Не queryClient.clear() (2026-11-01): при обновлении страницы сессия
  // приходит вторым событием, когда меню базы знаний и статья уже грузятся;
  // clear() «тихо» отменял эти запросы, а экран оставался подписан на
  // удалённые — вечный скелетон, пока не перейдёшь на другую базу или
  // статью. Теперь неактивные удаляются, активные перезапрашиваются, данные
  // на экране остаются до ответа (resetQueriesForUser в lib/query.ts).
  //
  // Но перезапрашивать открытую страницу можно только при входе (сессии не
  // было — появилась). Вышел (сессия кончилась, выход в другой вкладке) или
  // в другой вкладке вошёл другой человек — страница прежнего человека
  // спрашивала базу без сессии или от имени нового и показывала тост его
  // отказа («Не удалось открыть пользователя: Нет прав на это действие» на
  // карточке пользователя, 2026-12-16). Теперь при выходе запросы
  // останавливаются без перезапроса, а guard уводит на вход; при смене
  // человека вкладка перезагружается — guard и права нового человека
  // решают, что ему открыть (authChange в lib/query.ts).
  useEffect(() => {
    let userId: string | null | undefined;
    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      const next = session?.user.id ?? null;
      setSignedIn(next !== null);
      const change = authChange(userId, next);
      userId = next;
      const onAuthPage = window.location.pathname.startsWith("/auth");
      if (change === "signed-in") void resetQueriesForUser(queryClient);
      if (change === "signed-out") {
        void pauseQueriesSignedOut(queryClient);
        if (!onAuthPage) void router.invalidate();
      }
      if (change === "switched") {
        if (onAuthPage) void resetQueriesForUser(queryClient);
        else window.location.reload();
      }
    });
    return () => data.subscription.unsubscribe();
  }, [queryClient, router]);

  return (
    <QueryClientProvider client={queryClient}>
      {/* Required: nested routes render here. Removing <Outlet /> breaks all child routes. */}
      <Outlet />
      <UpdateBanner />
      <StandBadge />
      <Toaster richColors position="top-right" />
    </QueryClientProvider>
  );
}
