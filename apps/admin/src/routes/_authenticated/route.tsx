import { lazy, startTransition, Suspense, useEffect, useState } from "react";
import {
  createFileRoute,
  defaultStringifySearch,
  Navigate,
  Outlet,
  redirect,
  useRouterState,
} from "@tanstack/react-router";
import type { QueryClient } from "@tanstack/react-query";
import type { Session } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import { SidebarProvider } from "@/components/ui/sidebar";
import { AppSidebar } from "@/components/app-sidebar";
import { MobileTabBar } from "@/components/mobile-nav";
import { AdminShell } from "@/components/admin-shell";
import { StudioBranding } from "@/components/studio-branding";
import { AppShellSkeleton, RoutePendingSkeleton } from "@/components/skeletons";
import { hasStaffRole } from "@/lib/roles";
import { studiosQuery } from "@/hooks/use-studios";
import { staffProfileQuery } from "@/hooks/use-staff-profile";
import { adminPermissionsQuery, useAdminAccess } from "@/hooks/use-admin-access";
import { kbBasesQuery, kbOwnGrantsQuery } from "@/lib/kb/data";
import { acadAccessQuery } from "@/lib/academy/data";
import { warmShellCounts } from "@/lib/shell/counts";
import { anMeQuery } from "@/lib/analytics/data";
import { accessMeQuery } from "@/lib/access/data";
import { mcpStatusQuery } from "@/lib/mcp/data";
import { portalSettingsQuery } from "@/lib/notifications/data";
import { setFiltersUser, urlFiltersToRestore } from "@/lib/remembered-filters";
import { clearBootCache, restoreBootCache, saveBootCache, watchBootCache } from "@/lib/boot-cache";
import { useActiveStudioId } from "@/hooks/use-active-studio";
import { canOpenPath, canOpenSection, firstAllowedUrl } from "@/lib/nav-sections";
import { usePreloadSections } from "@/hooks/use-preload-sections";
import { useKeyboardViewport } from "@/hooks/use-keyboard-viewport";
import { useRootFlag } from "@/hooks/use-root-flag";
import { PortalBackground } from "@/components/notifications/portal-background";
import { PushPrompt } from "@/components/notifications/push-prompt";
import { InstallBanner } from "@/components/install/install-banner";
import { useEventCall } from "@/lib/calendar/event-call";
import { useTaskCopy, useTaskWindow } from "@/lib/tasks/task-window";

// Видеозвонки чатов — окно входящего и конференции (отдельный чанк).
const CallLayer = lazy(() =>
  import("@/components/chats/call-layer").then((m) => ({ default: m.CallLayer })),
);
// Окно задачи поверх любой страницы (из чата, уведомления) — отдельный чанк.
const loadTaskWindow = () => import("@/components/tasks/task-window-host");
const TaskWindowHost = lazy(() => loadTaskWindow().then((m) => ({ default: m.TaskWindowHost })));
/** Когда готовить окно задачи заранее: открытая страница уже получила своё. */
const TASK_WINDOW_WARM_MS = 2500;
// Звонок встречи календаря — чанк грузится, только когда в него вошли.
const EventCallLayer = lazy(() =>
  import("@/components/calendar/event-call-layer").then((m) => ({ default: m.EventCallLayer })),
);

/**
 * Кто уже прошёл полную проверку в этой вкладке. beforeLoad выполняется на
 * КАЖДОМ переходе между разделами: раньше это были два запроса по сети
 * подряд (getUser в GoTrue и роль в user_roles) до того, как раздел вообще
 * начинал открываться. Теперь полная проверка — один раз на человека, дальше
 * хватает сессии из localStorage (getSession без сети, пока жив токен).
 * Отозванную роль это не пропустит к данным: границу держит RLS.
 */
let verifiedUserId: string | null = null;

/**
 * Сессия вкладки — её держит в актуальном виде сам клиент Supabase (вход,
 * выход, в том числе в другой вкладке, обновление токена). Проверенному
 * человеку с живым токеном guard отвечает по ней сразу, без
 * `auth.getSession()`: тот каждый раз ждёт блокировку хранилища, а переход
 * между разделами всё это время стоял. Токен на исходе или сессии нет —
 * прежний путь через getSession (он и обновит токен).
 */
let tabSession: Session | null = null;
if (typeof window !== "undefined") {
  supabase.auth.onAuthStateChange((event, session) => {
    tabSession = session;
    if (!session) verifiedUserId = null;
    // Вышел — копия прав и меню на устройстве не остаётся.
    if (event === "SIGNED_OUT") clearBootCache();
  });
}
const TOKEN_MARGIN_MS = 30_000;

function verifiedTabUser() {
  const session = tabSession;
  if (!session || session.user.id !== verifiedUserId) return null;
  if ((session.expires_at ?? 0) * 1000 - Date.now() < TOKEN_MARGIN_MS) return null;
  return session.user;
}

/** Страница, на которую guard пускал в прошлый раз, — отличить переход в другой раздел. */
let lastGuardedPath: string | null = null;

/**
 * Дать браузеру нарисовать кадр. Переход в другой раздел сначала показывает
 * отклик — подсветку пункта и меню раздела, они меняются сразу по нажатию, —
 * и только потом строит страницу: иначе на телефоне всё это ждало одной
 * долгой отрисовки новой страницы. В фоновой вкладке кадров нет — не дольше
 * 50 мс (меньше defaultPendingMs роутера: скелетон из-за паузы не мелькнёт).
 */
function nextPaint(): Promise<void> {
  return new Promise((resolve) => {
    const timer = window.setTimeout(resolve, 50);
    requestAnimationFrame(() =>
      window.setTimeout(() => {
        window.clearTimeout(timer);
        resolve();
      }, 0),
    );
  });
}

/**
 * Запросы каркаса: права, меню, профиль, свои настройки (часовой пояс нужен
 * задачам и календарю до первого запроса). Их копия с прошлого открытия —
 * `lib/boot-cache.ts`. Новый запрос, без которого каркас не рисуется
 * (`useAdminAccess`), — и сюда, и в `warmShell`.
 */
const SHELL_KEYS = [
  studiosQuery.queryKey,
  adminPermissionsQuery.queryKey,
  staffProfileQuery.queryKey,
  kbBasesQuery.queryKey,
  kbOwnGrantsQuery.queryKey,
  acadAccessQuery.queryKey,
  anMeQuery.queryKey,
  accessMeQuery.queryKey,
  mcpStatusQuery.queryKey,
  portalSettingsQuery.queryKey,
];

/**
 * Меню, права и профиль нужны любой странице — грузим их сразу и параллельно
 * с проверкой, а не после неё по очереди. `fresh` — перезапросить, даже если
 * в кэше что-то есть (там копия с прошлого открытия).
 */
function warmShell(queryClient: QueryClient, fresh = false) {
  const time = fresh ? { staleTime: 0 } : {};
  void queryClient.prefetchQuery({ ...studiosQuery, ...time });
  void queryClient.prefetchQuery({ ...adminPermissionsQuery, ...time });
  void queryClient.prefetchQuery({ ...staffProfileQuery, ...time });
  void queryClient.prefetchQuery({ ...kbBasesQuery, ...time });
  void queryClient.prefetchQuery({ ...kbOwnGrantsQuery, ...time });
  void queryClient.prefetchQuery({ ...acadAccessQuery, ...time });
  void queryClient.prefetchQuery({ ...anMeQuery, ...time });
  void queryClient.prefetchQuery({ ...accessMeQuery, ...time });
  void queryClient.prefetchQuery({ ...mcpStatusQuery, ...time });
  void queryClient.prefetchQuery({ ...portalSettingsQuery, ...time });
  // Счётчики рейки — тем же мгновением: уходят одним запросом со счётчиками
  // «Академии» (lib/shell/counts.ts). В копию на устройстве не кладём:
  // вчерашние значки хуже пустых.
  warmShellCounts(queryClient, fresh);
}

let watchedClient: QueryClient | null = null;
/** Свежие ответы запросов каркаса — в копию на устройстве (проверенному человеку). */
function keepBootCache(queryClient: QueryClient) {
  if (watchedClient === queryClient) return;
  watchedClient = queryClient;
  watchBootCache(queryClient, () => verifiedUserId, SHELL_KEYS);
}

/**
 * Полная проверка входа фоном — для того, кого пустили по копии с прошлого
 * открытия: сессия на сервере (локальная могла быть отозвана) и право на
 * портал. Отказ — выход и экран входа; сбой сети отказом не считается
 * (человек остаётся, данные всё равно отдаёт база по RLS).
 */
async function verifyInBackground(userId: string) {
  const [user, staff] = await Promise.allSettled([
    supabase.auth.getUser(),
    hasStaffRole(supabase, userId),
  ]);
  let rejected = staff.status === "fulfilled" && !staff.value;
  if (user.status === "fulfilled") {
    const { data, error } = user.value;
    const status = error?.status;
    // 4xx — ответ сервера «сессии нет»; без кода — сеть.
    if (typeof status === "number" && status >= 400 && status < 500) rejected = true;
    if (data.user && data.user.id !== userId) rejected = true;
  }
  if (!rejected) return;
  // Пока шла проверка, во вкладке вошёл другой человек — его не трогаем.
  // (Сам отказ supabase-js мог уже снять сессию — тогда она пустая.)
  if (tabSession && tabSession.user.id !== userId) return;
  verifiedUserId = null;
  clearBootCache();
  // scope local — не трогаем сессии на других устройствах.
  await supabase.auth.signOut({ scope: "local" }).catch(() => {});
  window.location.replace("/auth");
}

export const Route = createFileRoute("/_authenticated")({
  ssr: false,
  beforeLoad: async ({ context: { queryClient }, location, preload }) => {
    const verifiedUser = verifiedTabUser();
    const sessionUser = verifiedUser ?? (await supabase.auth.getSession()).data.session?.user;
    if (!sessionUser) {
      verifiedUserId = null;
      // После входа — обратно сюда: ссылку на статью прислали тому, кто не вошёл.
      throw redirect({ to: "/auth", search: { redirect: location.href } });
    }

    // Раздел открыли из меню или ссылкой без фильтров — фильтры, как в
    // прошлый раз (lib/remembered-filters.ts). Переход внутри страницы без
    // фильтров — это «Сбросить», его не трогаем.
    setFiltersUser(sessionUser.id);
    if (!preload) {
      const restored = urlFiltersToRestore(
        location.pathname,
        lastGuardedPath,
        location.search as Record<string, unknown>,
      );
      if (restored) {
        lastGuardedPath = location.pathname;
        throw redirect({
          href:
            location.pathname +
            defaultStringifySearch(restored) +
            (location.hash ? "#" + location.hash : ""),
          replace: true,
        });
      }
    }

    keepBootCache(queryClient);
    // Первый раз во вкладке, а на устройстве есть копия прав и меню этого
    // человека (он уже проходил полную проверку): пускаем сразу — страница
    // запрашивает свои данные одновременно с проверкой, а не после неё.
    // Проверка входа и свежие права идут фоном.
    if (
      typeof window !== "undefined" &&
      verifiedUserId !== sessionUser.id &&
      restoreBootCache(queryClient, sessionUser.id, SHELL_KEYS)
    ) {
      verifiedUserId = sessionUser.id;
      warmShell(queryClient, true);
      void verifyInBackground(sessionUser.id);
      if (!preload) lastGuardedPath = location.pathname;
      return { user: sessionUser };
    }

    warmShell(queryClient);

    if (verifiedUserId === sessionUser.id) {
      if (!preload) {
        const changed = lastGuardedPath !== null && lastGuardedPath !== location.pathname;
        lastGuardedPath = location.pathname;
        if (verifiedUser && changed) await nextPaint();
      }
      return { user: sessionUser };
    }

    // Одной авторизации мало: клиент мобильного приложения — тоже
    // авторизованный пользователь этого же проекта Supabase. В админку
    // пускаем только сотрудников клубов и людей портала с ролями
    // (is_portal_user: сотрудник УК может быть без клуба).
    // Сбой самой проверки роли — исключение: страница ошибки с «Повторить»,
    // без выхода из аккаунта. getUser сверяет сессию с сервером (локальная
    // могла быть отозвана), роль проверяется одновременно с ним.
    // Отозванная сессия важнее сбоя проверки роли: сначала ответ getUser.
    const staffCheck = hasStaffRole(supabase, sessionUser.id);
    staffCheck.catch(() => {});
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user || data.user.id !== sessionUser.id) {
      throw redirect({ to: "/auth", search: { redirect: location.href } });
    }
    // scope local — не трогаем сессии на других устройствах.
    if (!(await staffCheck)) {
      await supabase.auth.signOut({ scope: "local" });
      throw redirect({ to: "/auth" });
    }

    // Кэш — только в браузере: на сервере (если когда-нибудь включат SSR
    // этого роута) модуль общий для всех посетителей.
    if (typeof window !== "undefined") {
      verifiedUserId = data.user.id;
      // Права могли ответить раньше проверки — тогда копия сохраняется здесь,
      // иначе её допишет keepBootCache с их ответом.
      saveBootCache(queryClient, data.user.id, SHELL_KEYS);
    }
    if (!preload) lastGuardedPath = location.pathname;
    return { user: data.user };
  },
  // Пока проверяется вход (и при ssr: false — в HTML с сервера) — скелетон
  // всего каркаса, а не белый экран.
  pendingComponent: AppShellSkeleton,
  component: AuthenticatedLayout,
});

/**
 * Каркас админки живёт здесь, а не в AdminShell на каждой странице.
 *
 * Иначе боковое меню размонтируется и монтируется заново при каждом переходе:
 * его прокрутка отскакивала наверх, а сама панель на кадр перерисовывалась.
 * В layout-роуте она монтируется один раз, а меняется только содержимое
 * Outlet — AdminShell рисует шапку с заголовком и тело страницы.
 */
function AuthenticatedLayout() {
  usePreloadSections();
  useKeyboardViewport();
  useRootFlag("shell");
  const eventCall = useEventCall();
  // Раз открытое окно задачи держим смонтированным — закрытие с анимацией.
  const [taskWindowUsed, setTaskWindowUsed] = useState(false);
  const taskWindow = useTaskWindow();
  const taskCopy = useTaskCopy();
  if ((taskWindow || taskCopy) && !taskWindowUsed) setTaskWindowUsed(true);
  // Кому открыты «Задачи» — закрытое окно готовим заранее: иначе первое нажатие
  // на задачу в чате ждало бы его код.
  const tasksOpen = canOpenSection(useAdminAccess(), "tasks");
  useEffect(() => {
    if (!tasksOpen) return;
    const timer = window.setTimeout(() => {
      void loadTaskWindow().then(
        () => startTransition(() => setTaskWindowUsed(true)),
        () => {},
      );
    }, TASK_WINDOW_WARM_MS);
    return () => window.clearTimeout(timer);
  }, [tasksOpen]);
  return (
    // Меню всегда развёрнуто: кнопку сворачивания убрали, а сохранённое в
    // cookie «свёрнуто» иначе оставило бы меню свёрнутым без пути назад.
    // На мобильном шторка управляется отдельно (openMobile) и работает как раньше.
    <SidebarProvider open>
      <StudioBranding />
      <PortalBackground />
      <PushPrompt />
      <Suspense fallback={null}>
        <CallLayer />
      </Suspense>
      {taskWindowUsed && (
        <Suspense fallback={null}>
          <TaskWindowHost />
        </Suspense>
      )}
      {eventCall && (
        <Suspense fallback={null}>
          <EventCallLayer />
        </Suspense>
      )}
      {/* h-dvh, а не h-screen: в мобильном Safari 100vh выше видимой области
          (под адресной строкой), и низ страницы с пагинацией уезжал за экран.
          На сенсорном экране — высота видимой части без клавиатуры
          (--app-height, useKeyboardViewport): иначе на iPhone клавиатура
          накрывала поле ввода чата и сдвигала страницу. */}
      {/*
        С md фон каркаса — цвет меню, а рабочая область лежит поверх него
        скруглённой панелью с тонкой тёмной рамкой сверху, справа и снизу:
        рамка продолжает меню. Слева отступа нет — там само меню. До md меню
        в шторке, рамка только съела бы ширину телефона — панель во весь экран.
      */}
      <div
        data-app-shell
        className="flex h-[var(--app-height,100dvh)] w-full overflow-hidden bg-canvas md:bg-sidebar md:py-1.5 md:pr-1.5"
      >
        <AppSidebar />
        <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden bg-canvas md:rounded-xl">
          {/* Телефон, портал открыт в браузере: «Установите портал». */}
          <InstallBanner />
          {/* Обёртка держит место страницы: если страница на кадр ничего не
              нарисовала (переход, редирект), нижняя панель телефона остаётся
              внизу, а не подпрыгивает к верху экрана. */}
          <div className="flex min-h-0 flex-1 flex-col">
            <AccessGate />
          </div>
          {/* Телефон: разделы — внизу, поверх рабочей области (components/mobile-nav.tsx). */}
          <MobileTabBar />
        </div>
      </div>
    </SidebarProvider>
  );
}

/**
 * Разделы, закрытые сотруднику в «Доступах»: страница не открывается, а
 * уводит на первую доступную. Это интерфейс, не защита: данные студии
 * ограничивает RLS (роль в студии), разделы рейки — has_admin_section.
 */
function AccessGate() {
  const pathname = useRouterState({ select: (router) => router.location.pathname });
  const studioId = useActiveStudioId();
  const access = useAdminAccess();

  // Пока права грузятся — скелетон открываемой страницы (её pendingComponent),
  // чтобы закрытая страница не мелькнула, а раскладка не прыгала.
  if (!access) return <RoutePendingSkeleton />;
  if (canOpenPath(access, studioId, pathname)) return <Outlet />;

  const fallback = firstAllowedUrl(access, studioId);
  if (fallback && fallback !== pathname) return <Navigate to={fallback} replace />;
  return (
    <AdminShell title="Нет доступа">
      <div className="rounded-lg border bg-background p-6 sm:p-8 text-center text-sm text-muted-foreground">
        Нет доступных разделов. Попросите администратора выдать роль в «Пользователях и ролях».
      </div>
    </AdminShell>
  );
}
