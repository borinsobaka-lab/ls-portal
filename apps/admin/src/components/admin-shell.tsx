import {
  createContext,
  lazy,
  Suspense,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useRouter, useRouterState } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Cat, RefreshCw, Sun } from "lucide-react";
import { StudioSwitcher } from "@/components/studio-switcher";
import { Button } from "@/components/ui/button";
import { HelpButton } from "@/components/help/help-button";
import { HeaderClientSearch } from "@/components/header-client-search";
import { BugReportButton } from "@/components/bug-report";
import { useHideBottomNav } from "@/lib/bottom-nav-store";
import { FLOATING_STACK_CLASS } from "@/lib/floating-layout";
import { KbBaseTabs, KbHeaderSearch } from "@/components/kb/kb-header";
import { WorkdayButton } from "@/components/workday/workday-button";
import { KB_ACTIONS_SLOT, KB_HEADER_ROW, KB_SEARCH_SLOT } from "@/lib/kb/header-layout";
import { MAIN_HEADER_GRID, MAIN_HEADER_STUDIO } from "@/lib/header-layout";
import { useKbDarkTheme } from "@/lib/kb/theme";
import { kbBaseIdOf, railSectionKey } from "@/lib/nav-sections";
import { PreviewStripeHere } from "@/components/preview-mark";
import { MOBILE_HEADER_ICON, MobileHeader } from "@/components/mobile-header";
import { WINDOW_CLOSE_PLACE } from "@/components/ui/window-button-place";
import { WindowButton, WindowCloseIcon } from "@/components/ui/window-button";
import { WindowOpenFlag } from "@/hooks/use-window-stage";
import { cn } from "@/lib/utils";
import { useClubHeader } from "@/hooks/use-clubs-open";
import { AnalyticsPresence } from "@/components/analytics/presence";
import { presenceDashboard } from "@/lib/analytics/core";
import { WORKSPACE_BACKDROP } from "@/lib/backdrop";

// Kate (AI SDK, markdown) — отдельным чанком: в общем каркасе он прибавлял к
// первой загрузке любой страницы ~80 kB, а открывают его редко. Наведение на
// кнопку начинает загрузку заранее.
const loadKateChat = () => import("@/components/kate-chat");
const KateChat = lazy(() => loadKateChat().then((m) => ({ default: m.KateChat })));

/**
 * Действия страницы («Продажа», «Добавить тренировку»…) — крупные кнопки,
 * плавающие в правом нижнем углу рабочей области. AdminShell ставит сюда
 * свой проп `actions`; раздел, где действие зависит от таба («Прочие
 * продажи»), рендерит FloatingActions сам — где угодно внутри страницы:
 * порталом они встают в тот же угол над «Сообщить об ошибке».
 * Размер и тень кнопок — `.fab-actions` в styles.css: на месте кнопкам
 * размер не задаём, там же запас снизу у main.
 * Рендерить один раз: внутри бывают диалоги со своим состоянием.
 */
/**
 * Место в плавающем углу AdminShell для FloatingActions, поставленного внутри
 * страницы: undefined — вне AdminShell (рисуется на месте), null — угол ещё
 * не смонтирован (ничего не рисуем, чтобы кнопка не мелькнула сверху).
 * Раньше такие кнопки оставались в потоке страницы — белые и вверху
 * раздела («Прочие продажи», роль; замечание владельца 2026-12-18).
 */
const FabSlotContext = createContext<HTMLElement | null | undefined>(undefined);

export function FloatingActions({ children }: { children: ReactNode }) {
  const slot = useContext(FabSlotContext);
  if (slot === undefined) return <FloatingActionsBox>{children}</FloatingActionsBox>;
  if (slot === null) return null;
  return createPortal(<FloatingActionsBox>{children}</FloatingActionsBox>, slot);
}

function FloatingActionsBox({ children }: { children: ReactNode }) {
  // Ширина кнопок — в --fab-width у рабочей области: по ней пагинация
  // отодвигает свои стрелки левее кнопок (styles.css, .data-pagination).
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    const main = el?.closest<HTMLElement>(".admin-main");
    if (!el || !main) return;
    const observer = new ResizeObserver(() =>
      main.style.setProperty("--fab-width", `${el.offsetWidth}px`),
    );
    observer.observe(el);
    return () => {
      observer.disconnect();
      main.style.removeProperty("--fab-width");
    };
  }, []);
  return (
    <div
      ref={ref}
      className="fab-actions pointer-events-auto flex flex-wrap items-center justify-end gap-3"
    >
      {children}
    </div>
  );
}

/**
 * Высота плавающего угла — в --fab-stack-h у рабочей области: по ней
 * считается запас снизу (--fab-clear в styles.css), даже когда кнопки
 * перенеслись на вторую строку.
 */
function measureFloatingStack(el: HTMLDivElement | null) {
  const main = el?.closest<HTMLElement>(".admin-main");
  if (!el || !main) return;
  const observer = new ResizeObserver(() =>
    main.style.setProperty("--fab-stack-h", `${el.offsetHeight}px`),
  );
  observer.observe(el);
  return () => {
    observer.disconnect();
    main.style.removeProperty("--fab-stack-h");
  };
}

export function AdminShell({
  title,
  actions,
  children,
  fill = false,
  hideHeaderOnMobile = false,
}: {
  title: string;
  actions?: ReactNode;
  children: ReactNode;
  /**
   * Рабочая область во всю высоту без полей и прокрутки — у страницы своя
   * (чаты: список и переписка). С md шапки портала нет (решение владельца
   * 2026-11-08: на ноутбуке чату нужна высота) — «Сообщить об ошибке»
   * ставит сама страница; на телефоне она в меню разделов.
   */
  fill?: boolean;
  /** На телефоне без шапки портала (у открытого чата — своя с «Назад»). */
  hideHeaderOnMobile?: boolean;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  // Страница во весь экран телефона (открытый чат) — без нижней панели.
  useHideBottomNav(hideHeaderOnMobile);
  const [kateOpen, setKateOpen] = useState(false);
  const [fabSlot, setFabSlot] = useState<HTMLElement | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  // База знаний — своя шапка (решение владельца 2026-10-25): вкладки баз и
  // поиск по базе вместо заголовка и поиска клиента, без Kate и выбора
  // клуба (базы общие для сети); главная базы, папки и статьи — на белом,
  // служебные страницы («Аналитика», «Шаблоны», «Корзина») — на канве.
  const kb = railSectionKey(pathname) === "kb";
  // Поиск клиента, «Рабочий день», Kate и выбор клуба — только в разделах
  // клуба и приложения (lib/launch.ts, useClubHeader); остальные разделы
  // общие для сети — в шапке только заголовок.
  const clubHeader = useClubHeader();
  const network = !kb && !clubHeader;
  const kbBaseId = kb ? kbBaseIdOf(pathname) : null;
  // «Посещаемость» «Аналитики»: страницы раздела шлют пульс (их /presence).
  const presence = presenceDashboard(pathname);
  // Тёмная тема базы знаний: класс на <html> вешает StudioBranding.
  const [kbDarkTheme, toggleKbTheme] = useKbDarkTheme();

  // «Обновить»: иконка крутится, пока перезагружаются лоадеры роута и
  // активные запросы, но не короче MIN_SPIN_MS — иначе быстрый ответ мигал бы
  // незаметно и казалось, что ничего не произошло.
  const refresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    const MIN_SPIN_MS = 700;
    try {
      await Promise.all([
        router.invalidate(),
        queryClient.invalidateQueries(),
        new Promise((r) => setTimeout(r, MIN_SPIN_MS)),
      ]);
    } finally {
      setRefreshing(false);
    }
  };

  // Все кнопки шапки — кружок с обводкой (outline), как в базе знаний
  // (решение владельца 2026-12-17). «Обновить» всегда самая правая в шапке:
  // её место не меняется от раздела к разделу.
  const refreshButton = (
    <Button
      variant="outline"
      size="icon"
      aria-label={refreshing ? "Обновляется…" : "Обновить"}
      title="Обновить"
      aria-busy={refreshing}
      className="shrink-0 disabled:opacity-100"
      disabled={refreshing}
      onClick={() => void refresh()}
    >
      <RefreshCw className={cn(refreshing && "animate-spin")} />
    </Button>
  );

  // Шапка телефона (до md) — components/mobile-header.tsx: название
  // раздела, «Обновить» иконкой, справа уведомления и аватарка; ниже —
  // поиск раздела. Кнопки — только иконкой, без кружков.
  const mobileHeader = (sticky: boolean) => (
    <MobileHeader
      sticky={sticky}
      title={kb ? "База знаний" : title}
      refreshing={refreshing}
      onRefresh={() => void refresh()}
      extras={
        <>
          <HelpButton compact />
          {kb && (
            <button
              type="button"
              className={MOBILE_HEADER_ICON}
              aria-pressed={kbDarkTheme}
              aria-label={kbDarkTheme ? "Светлая тема" : "Тёмная тема"}
              onClick={toggleKbTheme}
            >
              <Sun />
            </button>
          )}
          {clubHeader && !kb && (
            <button
              type="button"
              className={cn(MOBILE_HEADER_ICON, "text-violet-500")}
              aria-label="Kate — AI ассистент"
              onClick={() => setKateOpen(true)}
              onFocus={() => void loadKateChat()}
            >
              <Cat />
            </button>
          )}
        </>
      }
      below={
        kb ? (
          kbBaseId && <KbHeaderSearch key={kbBaseId} baseId={kbBaseId} className="min-w-0 flex-1" />
        ) : !network ? (
          <>
            <HeaderClientSearch className="min-w-0 flex-1" />
            <WorkdayButton />
          </>
        ) : null
      }
      after={kb ? <KbBaseTabs /> : null}
    />
  );

  return (
    <>
      {presence && <AnalyticsPresence dashboard={presence} />}
      {kb ? (
        // Раскладка — lib/kb/header-layout.ts: первая строка — поиск ровно по
        // центру, тема и «Обновить» у края; вторая — базы знаний (если их
        // больше одной). Заголовок страницы — для скринридера: название
        // статьи и так крупно над текстом.
        <header className="shrink-0 border-b bg-background text-foreground max-md:hidden">
          <div className={KB_HEADER_ROW}>
            <h1 className="sr-only">{title}</h1>
            {kbBaseId && (
              <KbHeaderSearch key={kbBaseId} baseId={kbBaseId} className={KB_SEARCH_SLOT} />
            )}
            <div className={KB_ACTIONS_SLOT}>
              <HelpButton />
              {/* Значок темы — всегда солнце (решение владельца 2026-11-01:
                  месяц из набора иконок не узнавали); включена ли тёмная —
                  aria-pressed и подсказка. */}
              <Button
                variant="outline"
                size="icon"
                className="shrink-0"
                aria-pressed={kbDarkTheme}
                aria-label={kbDarkTheme ? "Светлая тема" : "Тёмная тема"}
                title={kbDarkTheme ? "Светлая тема" : "Тёмная тема"}
                onClick={toggleKbTheme}
              >
                <Sun />
              </Button>
              {refreshButton}
            </div>
          </div>
          <KbBaseTabs />
        </header>
      ) : (
        <>
          {/*
        Шапка сплошная белая: она не перекрывает прокручиваемый контент (main —
        соседний блок), поэтому полупрозрачность только подмешивала подложку и
        размывала границу между шапкой и рабочей областью.

        С lg — три части: слева заголовок, по центру поиск клиента и
        «Рабочий день», справа Kate, выбор клуба и «Обновить» (всегда
        самая правая, решение владельца 2026-12-17). С xl — сетка
        (MAIN_HEADER_GRID): крайние колонки равны и не меньше правой части,
        заголовок обрезается, поэтому поиск стоит на одном месте на всех
        страницах, какой бы длины ни был заголовок (решение владельца
        2026-10-26: поиск «скакал» при переходе между разделами). С lg до xl
        места на равные колонки нет — заголовок берёт ширину по тексту.
        Узкий экран (до lg): первая строка — заголовок, «Рабочий
        день», Kate, «Обновить»; поиск — второй строкой на всю ширину, а выбор
        клуба — в низ бокового меню (AppSidebar).
        Действия страницы в шапку больше не ставим — они плавают в правом
        нижнем углу (FloatingActions).
        На телефоне (до md) шапка белая, как на компьютере (решение владельца
        2026-12-19), без кнопки меню раздела: меню открывает правая кнопка
        нижней панели (components/mobile-nav.tsx).
      */}
          <header
            className={cn(
              "flex shrink-0 flex-wrap items-center gap-2 border-b bg-background px-3 py-2 lg:h-16 lg:flex-nowrap lg:gap-3 lg:px-4 lg:py-0",
              !network && MAIN_HEADER_GRID,
              // На телефоне — своя шапка (MobileHeader); у fill с md шапки нет.
              "max-md:hidden",
              fill && "md:hidden",
            )}
          >
            {/* До xl заголовок берёт ширину по тексту и сжимается вместе с
            поиском (поиск — до min-w-56); с xl — левая колонка сетки, длинный
            обрезается. Не shrink-[0.1]: когда поиск упирается в минимум, браузер
            отдаёт заголовку лишь 0,1 нехватки — шапка вылезала за край. */}
            <div className="flex min-w-0 flex-1 items-center gap-2 lg:basis-auto xl:col-start-1">
              {/*
            Заголовок раздела: font-semibold — тот же вес, что у заголовков
            диалогов и карточек, и он же прописан в дизайн-системе как вес
            ведущего элемента. Трекинг не задаём руками: он зашит в токен
            --text-2xl--letter-spacing. leading-tight обязателен — заголовок под
            truncate, а у «Промокодов» и «Пуш-уведомлений» есть выносные
            элементы (р, у), их бы срезало. На телефоне ступенью меньше (xl):
            в 2xl «Отмены автопродления» не помещались рядом с кнопками.
          */}
              {/* Длинное название (база знаний, клуб) обрезается — целиком в подсказке. */}
              <h1
                title={title}
                className="min-w-0 truncate text-xl font-semibold leading-tight lg:text-2xl"
              >
                {title}
              </h1>
              {fill && <BugReportButton variant="header" className="ml-auto" />}
            </div>

            {!network && (
              // Поиск и «Рабочий день» — средняя колонка с xl; до xl обёртка
              // не мешает (contents): поиск — своей строкой или по центру.
              <div className="contents xl:col-start-2 xl:flex xl:items-center xl:gap-2">
                <HeaderClientSearch className="order-last w-full lg:order-none lg:w-auto lg:min-w-56 lg:flex-[0_1_30rem] xl:min-w-0 xl:flex-1" />
                <WorkdayButton />
              </div>
            )}

            {/* Справа: Kate, выбор клуба и «Обновить» — последней, у края
                шапки на всех страницах (в разделах сети — только она). */}
            <div
              className={cn(
                "flex shrink-0 items-center justify-end gap-2",
                !network && "lg:flex-1 lg:basis-0 xl:col-start-3",
              )}
            >
              {!network && (
                <button
                  type="button"
                  onClick={() => setKateOpen(true)}
                  onPointerEnter={() => void loadKateChat()}
                  onFocus={() => void loadKateChat()}
                  aria-label="Kate — AI ассистент"
                  className="ai-gradient group relative inline-flex h-10 shrink-0 items-center gap-2 overflow-hidden rounded-full px-4 text-sm font-medium text-white transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 max-sm:w-10 max-sm:justify-center max-sm:px-0"
                >
                  <Cat className="h-4 w-4" />
                  <span className="max-sm:hidden">Kate</span>
                </button>
              )}
              {/* Выход — в окне «Мой аккаунт», по аватарке в рейке слева (RailAccount). */}
              {!network && (
                <div className="hidden items-center gap-2 lg:flex">
                  <StudioSwitcher triggerClassName={MAIN_HEADER_STUDIO} />
                </div>
              )}
              <HelpButton />
              {refreshButton}
            </div>
          </header>
        </>
      )}
      {/* Раздел в разработке (PREVIEW_SECTIONS) — полоса под шапкой (решение
          владельца 2026-12-17). Шапка скрыта на телефоне — и полоса. */}
      {/* На телефоне полоса — внизу серой шапки (MobileHeader). */}
      <PreviewStripeHere className="max-md:hidden" />
      {/*
        На телефоне поля рабочей области уже: p-6 съедал 48px из 390.
        admin-main: пока на странице есть плавающие действия, снизу добавляется
        запас (styles.css) — последняя строка таблицы и пагинация
        прокручиваются из-под кнопок.
      */}
      {fill ? (
        // Панель телефона лежит поверх: страница во весь экран (чаты) идёт под
        // неё, запас снизу — у её прокрутки (у списка чатов), иначе под панелью
        // виден фон каркаса другого цвета (замечание владельца 2026-12-17).
        <>
          {!hideHeaderOnMobile && mobileHeader(false)}
          <main className="min-h-0 flex-1 overflow-hidden">{children}</main>
        </>
      ) : (
        <main
          className={cn(
            "admin-main flex-1 overflow-auto p-3 sm:p-4 lg:p-6",
            // Телефон: серая шапка закреплена, лист с содержимым наезжает на
            // неё (styles.css, .admin-main-sheet / .admin-sheet).
            !hideHeaderOnMobile && "admin-main-sheet",
            // Мягкий градиент сверху на канве, как на входе (решение
            // владельца 2026-12-17; с 2026-12-19 — и на телефоне), и в базе
            // знаний: там текст, шапка раздела и оглавление — на белых
            // плашках (KB_PLAQUE).
            kb && "text-foreground",
            WORKSPACE_BACKDROP,
          )}
        >
          {!hideHeaderOnMobile && mobileHeader(true)}
          <div
            className={cn(
              // С md обёртки как бы нет (contents) — раскладка страниц прежняя.
              "md:contents",
              !hideHeaderOnMobile &&
                "admin-sheet max-md:soft-backdrop max-md:[--backdrop-base:var(--background)]",
            )}
          >
            <FabSlotContext.Provider value={fabSlot}>{children}</FabSlotContext.Provider>
          </div>
          {/* Правый нижний угол: действия страницы, под ними — «Сообщить об
              ошибке» (решение владельца 2026-11-01; на телефоне — в меню
              разделов, 2026-12-24). */}
          <div ref={measureFloatingStack} className={FLOATING_STACK_CLASS}>
            {actions && <FloatingActionsBox>{actions}</FloatingActionsBox>}
            {/* Сюда порталом встают FloatingActions из самой страницы. */}
            <div ref={setFabSlot} className="contents" />
            <BugReportButton />
          </div>
        </main>
      )}

      <DialogPrimitive.Root open={kateOpen} onOpenChange={setKateOpen}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/20 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0" />
          {/* На телефоне чат — во весь экран: в окне 80vh клавиатура съедала ленту. */}
          <DialogPrimitive.Content className="fixed inset-0 z-50 outline-none data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 md:inset-auto md:left-1/2 md:top-1/2 md:w-[calc(100vw-2rem)] md:max-w-3xl lg:max-w-5xl md:-translate-x-1/2 md:-translate-y-1/2 md:data-[state=closed]:zoom-out-95 md:data-[state=open]:zoom-in-95">
            <WindowOpenFlag />
            <DialogPrimitive.Title className="sr-only">Kate — AI ассистент</DialogPrimitive.Title>
            <DialogPrimitive.Description className="sr-only">
              Спросите Kate о клиентах, тренерах, расписании или абонементах.
            </DialogPrimitive.Description>
            <Suspense
              fallback={
                <div className="mx-auto h-dvh w-full max-w-3xl lg:max-w-5xl rounded-lg border bg-background max-md:rounded-none max-md:border-0 md:h-[min(80vh,720px)]" />
              }
            >
              <KateChat heightClass="h-dvh md:h-[min(80vh,720px)]" fullscreenOnMobile />
            </Suspense>
            {/* Во весь экран подложки не видно — закрыть окно иначе нечем. */}
            <DialogPrimitive.Close asChild>
              <WindowButton className={cn(WINDOW_CLOSE_PLACE, "z-20 md:hidden")}>
                <WindowCloseIcon />
              </WindowButton>
            </DialogPrimitive.Close>
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
    </>
  );
}
