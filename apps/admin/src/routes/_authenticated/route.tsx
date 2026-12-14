import { lazy, Suspense } from "react";
import {
  createFileRoute,
  Navigate,
  Outlet,
  redirect,
  useRouterState,
} from "@tanstack/react-router";
import type { Session } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import { SidebarProvider } from "@/components/ui/sidebar";
import { AppSidebar } from "@/components/app-sidebar";
import { AdminShell } from "@/components/admin-shell";
import { StudioBranding } from "@/components/studio-branding";
import { AppShellSkeleton, RoutePendingSkeleton } from "@/components/skeletons";
import { hasStaffRole } from "@/lib/roles";
import { studiosQuery } from "@/hooks/use-studios";
import { staffProfileQuery } from "@/hooks/use-staff-profile";
import { adminPermissionsQuery, useAdminAccess } from "@/hooks/use-admin-access";
import { kbBasesQuery, kbOwnGrantsQuery } from "@/lib/kb/data";
import { acadAccessQuery } from "@/lib/academy/data";
import { anMeQuery } from "@/lib/analytics/data";
import { accessMeQuery } from "@/lib/access/data";
import { useActiveStudioId } from "@/hooks/use-active-studio";
import { canOpenPath, firstAllowedUrl } from "@/lib/nav-sections";
import { usePreloadSections } from "@/hooks/use-preload-sections";
import { useKeyboardViewport } from "@/hooks/use-keyboard-viewport";
import { PortalBackground } from "@/components/notifications/portal-background";

// Видеозвонки чатов — окно входящего и конференции (отдельный чанк).
const CallLayer = lazy(() =>
  import("@/components/chats/call-layer").then((m) => ({ default: m.CallLayer })),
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
  supabase.auth.onAuthStateChange((_event, session) => {
    tabSession = session;
    if (!session) verifiedUserId = null;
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

    // Меню, права и профиль нужны любой странице — грузим их сразу и
    // параллельно с проверкой, а не после неё по очереди.
    void queryClient.prefetchQuery(studiosQuery);
    void queryClient.prefetchQuery(adminPermissionsQuery);
    void queryClient.prefetchQuery(staffProfileQuery);
    void queryClient.prefetchQuery(kbBasesQuery);
    void queryClient.prefetchQuery(kbOwnGrantsQuery);
    void queryClient.prefetchQuery(acadAccessQuery);
    void queryClient.prefetchQuery(anMeQuery);
    void queryClient.prefetchQuery(accessMeQuery);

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
    if (typeof window !== "undefined") verifiedUserId = data.user.id;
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
  return (
    // Меню всегда развёрнуто: кнопку сворачивания убрали, а сохранённое в
    // cookie «свёрнуто» иначе оставило бы меню свёрнутым без пути назад.
    // На мобильном шторка управляется отдельно (openMobile) и работает как раньше.
    <SidebarProvider open>
      <StudioBranding />
      <PortalBackground />
      <Suspense fallback={null}>
        <CallLayer />
      </Suspense>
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
      <div className="flex h-[var(--app-height,100dvh)] w-full overflow-hidden bg-canvas md:bg-sidebar md:py-1.5 md:pr-1.5">
        <AppSidebar />
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-canvas md:rounded-xl">
          <AccessGate />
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
      <div className="rounded-lg border bg-background p-8 text-center text-sm text-muted-foreground">
        Нет доступных разделов. Попросите администратора выдать роль в «Пользователях и ролях».
      </div>
    </AdminShell>
  );
}
