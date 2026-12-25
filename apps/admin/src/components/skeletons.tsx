import { Fragment, type ReactNode } from "react";
import { useHydrated, useRouter, useRouterState } from "@tanstack/react-router";
import { Bug, RefreshCw, Sun } from "lucide-react";

import { HelpButton } from "@/components/help/help-button";
import { Skeleton } from "@/components/ui/skeleton";
import { RailVersion } from "@/components/rail-version";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { MAIN_HEADER_GRID } from "@/lib/header-layout";
import {
  KB_ACTIONS_SLOT,
  KB_HEADER_ROW,
  KB_SEARCH_SLOT,
  KB_TABS_ROW,
  kbTabsRowMemory,
} from "@/lib/kb/header-layout";
import { BUG_BUTTON_CLASS, FLOATING_STACK_CLASS } from "@/lib/floating-layout";
import { cn } from "@/lib/utils";
import { useClubHeader } from "@/hooks/use-clubs-open";
import { PreviewStripeHere } from "@/components/preview-mark";
import { WORKSPACE_BACKDROP } from "@/lib/backdrop";

/*
 * Скелетоны админки — состояние ПЕРВОЙ загрузки: вместо пустоты, нулей или
 * спиннера показываем болванку ИМЕННО ЭТОГО раздела — его шапку, фильтры,
 * колонки и блоки. Чужая болванка (таблица на месте карточек скриптов) хуже
 * пустоты: страница «перепрыгивает» из одной раскладки в другую.
 *
 * Полная инструкция — .interface-design/system.md, «Скелетоны». Коротко:
 *  - у каждой страницы свой скелетон в components/page-skeletons.tsx
 *    (шапка ShellSkeleton с настоящим заголовком + тело из блоков ниже) и
 *    `pendingComponent` в её роуте. Его же показывают AccessGate, каркас до
 *    входа — через RoutePendingSkeleton;
 *  - данные внутри уже открытой страницы — TableSkeletonRows в настоящей
 *    таблице, тело-скелетон раздела (например, ScriptsListSkeleton) и т. п.
 *
 * Блоки:
 *   ShellSkeleton ........... шапка AdminShell с заголовком + <main>
 *   ToolbarSkeleton ......... плашка TableToolbar с теми же контролами
 *   TableCardSkeleton ....... таблица с настоящими заголовками колонок
 *   TableSkeletonRows ....... строки внутри настоящей таблицы
 *   CardSkeleton ............ простые карточки (лента истории и т. п.)
 *   MenuSkeleton / RailSkeleton — меню и рейка на тёмной панели
 */

/**
 * Строки-скелетоны для состояния загрузки таблицы: вместо одиночного спиннера
 * показываем «болванку» таблицы — высота списка не скачет, и видно, что грузится
 * именно таблица.
 *
 * Использование вместо спиннера:
 *   {loading ? <TableSkeletonRows columns={11} /> : ...}
 */
export function TableSkeletonRows({ columns, rows = 8 }: { columns: number; rows?: number }) {
  return (
    <>
      {Array.from({ length: rows }).map((_, r) => (
        <TableRow key={r}>
          {Array.from({ length: columns }).map((_, c) => (
            <TableCell key={c} className="py-3">
              {/* Первая колонка шире — обычно это имя/название. */}
              <Skeleton className={c === 0 ? "h-4 w-40" : "h-4 w-16"} />
            </TableCell>
          ))}
        </TableRow>
      ))}
    </>
  );
}

/**
 * Скелетон для карточных списков и форм (разделы без таблицы).
 */
export function CardSkeleton({ rows = 3, className }: { rows?: number; className?: string }) {
  return (
    <div className={className}>
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="mb-3 rounded-lg border bg-background p-4">
          <Skeleton className="h-4 w-1/3" />
          <Skeleton className="mt-2 h-3 w-2/3" />
        </div>
      ))}
    </div>
  );
}

/**
 * Болванка кнопки или контрола. Строка — класс ширины (w-40, w-48: селекты,
 * поля); объект — кнопка, ширину которой задаёт её настоящий текст
 * (невидимый внутри болванки), поэтому она совпадает с кнопкой до пикселя.
 */
export type ControlSkeleton = string | { label: string; icon?: boolean; className?: string };

export function ControlSkeletonView({ control }: { control: ControlSkeleton }) {
  if (typeof control === "string") return <Skeleton className={cn("h-10 max-md:h-9", control)} />;
  return (
    <Skeleton
      className={cn(
        // Болванка кнопки — пилюля, как Button; строка-класс выше — поле.
        "inline-flex h-10 max-md:h-9 shrink-0 items-center gap-2 rounded-full px-4 text-sm font-medium",
        control.className,
      )}
    >
      <span className="invisible inline-flex items-center gap-2 whitespace-nowrap">
        {control.icon !== false && <span className="size-4" />}
        {control.label}
      </span>
    </Skeleton>
  );
}

/**
 * Шапка страницы как в AdminShell: та же разметка и классы, настоящий
 * заголовок раздела; плавающие кнопки действий — болванки по их тексту.
 * Данных не ждёт — можно рисовать до загрузки чего угодно (каркас до входа).
 */
export function ShellSkeleton({
  title,
  actions = [],
  kb = false,
  network = false,
  children,
}: {
  title: string;
  /** Кнопки действий страницы — как в настоящих actions AdminShell. */
  actions?: ControlSkeleton[];
  /**
   * Шапка базы знаний: вкладки баз и поиск по базе (рабочая область — канва
   * с градиентом, как у всех; "tool" — служебная страница базы).
   */
  kb?: boolean | "tool";
  /** Раздел, общий для сети («Академия»): в шапке только заголовок. */
  network?: boolean;
  children: ReactNode;
}) {
  // Шапка клуба — только в разделах клуба (lib/launch.ts), как у AdminShell.
  // Права лежат в кэше браузера, сервер их не знает и рисует шапку без клуба:
  // до гидратации — так же, иначе разметка не сойдётся и React нарисует
  // страницу заново (ошибка #418).
  const hydrated = useHydrated();
  const clubHeader = useClubHeader() && hydrated;
  network ||= !kb && !clubHeader;
  return (
    <>
      {kb ? (
        <header className="shrink-0 border-b bg-background max-md:hidden">
          <div className={KB_HEADER_ROW}>
            <h1 className="sr-only">{title}</h1>
            {/* Поиск по центру и кнопки — те же колонки, что у AdminShell. */}
            <Skeleton className={cn("h-10 max-md:h-9", KB_SEARCH_SLOT)} />
            {/* Тема и «Обновить» — два кружка, как в AdminShell. */}
            <div className={KB_ACTIONS_SLOT}>
              <HelpButton />
              <span className="inline-flex size-10 max-md:size-9 shrink-0 items-center justify-center rounded-full border">
                <Sun className="size-4" />
              </span>
              <span className="inline-flex size-10 max-md:size-9 shrink-0 items-center justify-center rounded-full border">
                <RefreshCw className="size-4" />
              </span>
            </div>
          </div>
          {/* Строка баз — если она была у последней шапки (баз больше одной). */}
          {kbTabsRowMemory.shown && (
            <div className={KB_TABS_ROW}>
              {/* Телефон — выпадающий список баз, с md — вкладки. */}
              <div className="flex w-full items-center gap-3 md:hidden">
                <span className="shrink-0 text-sm font-medium whitespace-nowrap text-muted-foreground">
                  База знаний
                </span>
                <Skeleton className="h-10 max-md:h-9 min-w-0 flex-1" />
              </div>
              <div className="flex max-w-full gap-1 overflow-hidden max-md:hidden">
                {Array.from({ length: 3 }, (_, i) => (
                  <Skeleton key={i} className="h-10 max-md:h-9 w-36 shrink-0 rounded-full" />
                ))}
              </div>
            </div>
          )}
        </header>
      ) : (
        <header
          className={cn(
            "flex shrink-0 flex-wrap items-center gap-2 border-b bg-background px-3 py-2 max-md:hidden lg:h-16 lg:flex-nowrap lg:gap-3 lg:px-4 lg:py-0",
            !network && MAIN_HEADER_GRID,
          )}
        >
          <div className="flex min-w-0 flex-1 items-center gap-2 lg:basis-auto xl:col-start-1">
            <h1 className="min-w-0 truncate text-xl font-semibold leading-tight lg:text-2xl">
              {title}
            </h1>
          </div>
          {!network && (
            // Поиск клиента и «Рабочий день» — как в AdminShell.
            <div className="contents xl:col-start-2 xl:flex xl:items-center xl:gap-2">
              <Skeleton className="order-last h-10 max-md:h-9 w-full lg:order-none lg:w-auto lg:min-w-56 lg:flex-[0_1_30rem] xl:min-w-0 xl:flex-1" />
              <Skeleton className="h-10 w-10 max-md:h-9 max-md:w-9 shrink-0 rounded-full sm:w-36 lg:max-xl:w-10" />
            </div>
          )}
          <div
            className={cn(
              "flex shrink-0 items-center justify-end gap-2",
              !network && "lg:flex-1 lg:basis-0 xl:col-start-3",
            )}
          >
            {!network && (
              <>
                <Skeleton className="h-10 w-10 max-md:h-9 max-md:w-9 shrink-0 rounded-full sm:w-20" />
                {/* Выбор клуба; выход — в окне аккаунта (RailAccount), не в шапке. */}
                <div className="hidden items-center gap-2 lg:flex">
                  <Skeleton className="h-10 max-md:h-9 w-60 xl:w-44" />
                </div>
              </>
            )}
            <HelpButton />
            {/* «Обновить» — всегда самая правая, кружок с обводкой. */}
            <span className="inline-flex size-10 max-md:size-9 shrink-0 items-center justify-center rounded-full border">
              <RefreshCw className="size-4" />
            </span>
          </div>
        </header>
      )}
      {/* Раздел в разработке — та же полоса под шапкой, что у AdminShell
          (на телефоне — внизу серой шапки). */}
      <PreviewStripeHere className="max-md:hidden" />
      <main
        className={cn(
          "admin-main admin-main-sheet flex-1 overflow-auto p-3 sm:p-4 lg:p-6",
          // Градиент — как у AdminShell: на всех ширинах, во всех разделах.
          WORKSPACE_BACKDROP,
        )}
        aria-busy="true"
      >
        {/* Телефон — серая шапка и белый лист, как у AdminShell (MobileHeader). */}
        <header className="sticky top-0 z-0 shrink-0 bg-mobile-header pb-3 md:hidden">
          <div className="flex h-14 items-center gap-2 pr-2 pl-4">
            <h1 className="min-w-0 truncate text-xl leading-tight font-semibold text-foreground/75">
              {kb ? "База знаний" : title}
            </h1>
            <RefreshCw className="size-4 shrink-0 text-muted-foreground" />
            <div className="ml-auto flex shrink-0 items-center gap-2">
              <Skeleton className="size-8 rounded-full" />
              <Skeleton className="size-9 rounded-full" />
            </div>
          </div>
          {(kb || !network) && (
            <div className="px-3 pb-3">
              <Skeleton className="h-10 max-md:h-9 w-full" />
            </div>
          )}
          <PreviewStripeHere />
        </header>
        <div className="admin-sheet md:contents max-md:soft-backdrop max-md:[--backdrop-base:var(--background)]">
          {children}
        </div>
        {/* Плавающий угол — как в AdminShell: действия страницы («пилюли»
            размера .fab-actions button), под ними «Сообщить об ошибке». */}
        <div className={FLOATING_STACK_CLASS}>
          {actions.length > 0 && (
            <div className="fab-actions flex flex-wrap items-center justify-end gap-3">
              {actions.map((a, i) => (
                <ControlSkeletonView
                  key={i}
                  control={
                    typeof a === "string"
                      ? cn("h-12 rounded-full", a)
                      : {
                          ...a,
                          className: cn("h-12 rounded-full px-5 text-[0.9375rem]", a.className),
                        }
                  }
                />
              ))}
            </div>
          )}
          <span className={BUG_BUTTON_CLASS} aria-hidden="true">
            <Bug className="size-4" />
            <span>Сообщить об ошибке</span>
          </span>
        </div>
      </main>
    </>
  );
}

/**
 * Плашка фильтров (TableToolbar): те же классы, на телефоне те же правила
 * раскладки (styles.css, .table-toolbar). `search` — поле поиска,
 * `controls` — остальные контролы по порядку (см. ControlSkeleton).
 */
export function ToolbarSkeleton({
  search = true,
  controls = [],
  children,
  tabs,
  sticky = false,
}: {
  search?: boolean;
  controls?: ControlSkeleton[];
  children?: ReactNode;
  /** Строка табов первого уровня — как проп `tabs` у TableToolbar. */
  tabs?: ReactNode;
  /** На телефоне закреплена под шапкой — как `sticky` у TableToolbar. */
  sticky?: boolean;
}) {
  const stickyClass = sticky ? "mobile-sticky-bar" : undefined;
  const hasRow = search || controls.length > 0 || !!children;
  // На телефоне лишние фильтры за кнопкой — по тем же правилам, что у страницы.
  const collapsible = controls.length >= (search ? 2 : 3);
  const toggle = collapsible && (
    <span className="toolbar-filters-toggle size-9 rounded-full border bg-background sm:hidden" />
  );
  const row = hasRow && (
    <div
      data-collapsible={collapsible ? "" : undefined}
      className={cn(
        "table-toolbar flex flex-wrap items-center gap-2 p-2 sm:px-3",
        tabs ? "border-t" : cn("rounded-lg border bg-background", stickyClass),
      )}
    >
      {search && <Skeleton className="toolbar-search h-10 max-md:h-9 w-full max-w-96" />}
      {search && toggle}
      {controls.map((c, i) => (
        <Fragment key={i}>
          <ControlSkeletonView control={c} />
          {i === 0 && !search && toggle}
        </Fragment>
      ))}
      {children}
    </div>
  );
  if (!tabs) return row || null;
  return (
    <div className={cn("rounded-lg border bg-background", stickyClass)}>
      <div className="toolbar-tabs overflow-x-auto p-2 sm:px-3">{tabs}</div>
      {row}
    </div>
  );
}

/** Подвал пагинации (DataPagination): «строк на странице», счётчик, стрелки. */
function PaginationSkeleton() {
  const arrow = "size-10 max-md:size-9 shrink-0 rounded-full border bg-background";
  return (
    <div className="flex items-center justify-between gap-2 rounded-b-lg border-t bg-background px-2 py-2 sm:gap-3 sm:px-3">
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <span className="max-sm:hidden">Строк на странице</span>
        <Skeleton className="h-10 max-md:h-9 w-20" />
      </div>
      <div className="flex items-center gap-2 sm:gap-3">
        <Skeleton className="h-4 w-20" />
        <div className="flex items-center gap-1">
          <span className={cn(arrow, "max-sm:hidden")} />
          <span className={arrow} />
          <Skeleton className="mx-1 h-4 w-8 sm:mx-2" />
          <span className={arrow} />
          <span className={cn(arrow, "max-sm:hidden")} />
        </div>
      </div>
    </div>
  );
}

/**
 * Таблица раздела целиком: обёртка, настоящие заголовки колонок (те же, что
 * у страницы, — по ним видно, что это за таблица, и на телефоне карточки
 * получают подписи) и строки-болванки. `title` — полоса над таблицей
 * («История операций»), `pagination` — подвал DataPagination.
 */
export type HeaderSkeleton = string | { label: string; className?: string };

export function TableCardSkeleton({
  headers,
  rows = 8,
  title,
  pagination = false,
}: {
  /** Заголовки колонок страницы; объект — с классом ширины колонки. */
  headers: HeaderSkeleton[];
  rows?: number;
  title?: string;
  pagination?: boolean;
}) {
  return (
    <div className="rounded-lg border bg-background">
      {title && <div className="border-b px-4 py-2 text-lg font-semibold">{title}</div>}
      <Table>
        <TableHeader>
          <TableRow>
            {headers.map((h, i) =>
              typeof h === "string" ? (
                <TableHead key={i}>{h}</TableHead>
              ) : (
                <TableHead key={i} className={h.className}>
                  {h.label}
                </TableHead>
              ),
            )}
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableSkeletonRows columns={headers.length} rows={rows} />
        </TableBody>
      </Table>
      {pagination && <PaginationSkeleton />}
    </div>
  );
}

/**
 * Типовой раздел, о котором ничего не известно: фильтры и таблица. Только
 * запасной вариант (роут без своего скелетона) — у каждой страницы должен
 * быть свой, см. page-skeletons.tsx.
 */
function PageBodySkeleton() {
  return (
    <div className="space-y-3">
      <ToolbarSkeleton controls={["w-40"]} />
      <div className="rounded-lg border bg-background">
        <Table>
          <TableBody>
            <TableSkeletonRows columns={6} />
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

/** Запасная страница целиком — роут без своего pendingComponent. */
export function PageSkeleton() {
  return (
    <ShellSkeleton title="">
      <PageBodySkeleton />
    </ShellSkeleton>
  );
}

/**
 * Скелетон страницы, которая сейчас открывается: pendingComponent её роута
 * (последнего в цепочке). Нужен там, где страница уже известна, а её
 * компонент ещё нельзя показывать: AccessGate (права грузятся), каркас до
 * проверки входа.
 */
export function RoutePendingSkeleton() {
  const router = useRouter();
  const routeId = useRouterState({ select: (s) => s.matches[s.matches.length - 1]?.routeId });
  const route = routeId ? router.looseRoutesById[routeId] : undefined;
  const Pending = route?.options.pendingComponent;
  // Свой скелетон есть только у страниц; у layout-роута это сам каркас.
  if (!Pending || Pending === AppShellSkeleton || Pending === RoutePendingSkeleton)
    return <PageSkeleton />;
  return <Pending />;
}

/**
 * Пункты бокового меню на тёмной панели. Обычный Skeleton там не виден
 * (серый на тёмном), поэтому заливка — белая полупрозрачная, как подложка
 * активного пункта.
 */
export function MenuSkeleton({ items = 6 }: { items?: number }) {
  return (
    <div className="space-y-1 px-2 py-1" aria-busy="true" aria-label="Загрузка меню">
      <Skeleton className="mx-2 mb-2 mt-1 h-3 w-16 bg-white/10" />
      {Array.from({ length: items }).map((_, i) => (
        <div key={i} className="flex h-8 items-center gap-2 px-2">
          <Skeleton className="size-5 shrink-0 rounded-full bg-white/10" />
          {/* Ширины фиксированные, не случайные: SSR и клиент рисуют одно и то же. */}
          <Skeleton className="h-4 bg-white/10" style={{ width: `${55 + ((i * 17) % 35)}%` }} />
        </div>
      ))}
    </div>
  );
}

/** Разделы рейки (иконка + подпись) на тёмном фоне — пока не пришли права. */
export function RailSkeleton({ items, iconOnly }: { items: number; iconOnly?: boolean }) {
  return (
    <>
      {Array.from({ length: items }).map((_, i) => (
        <div key={i} className="flex w-full flex-col items-center gap-1.5 py-2" aria-hidden="true">
          <Skeleton className="size-5 rounded-full bg-white/10" />
          {!iconOnly && <Skeleton className="h-2.5 w-10 bg-white/10" />}
        </div>
      ))}
    </>
  );
}

/**
 * Весь каркас админки — до того, как известно, что пользователь вошёл и он
 * сотрудник (pendingComponent у `_authenticated`). Повторяет разметку
 * layout-роута: рейка + меню на тёмном фоне, справа скруглённая рабочая
 * область. Хуков с данными здесь нет и быть не должно: запросы до проверки
 * входа закэшировали бы пустые ответы.
 */
export function AppShellSkeleton() {
  return (
    <div className="flex h-dvh w-full overflow-hidden bg-canvas md:bg-sidebar md:py-1.5 md:pr-1.5">
      <div className="hidden w-[calc(var(--rail-width)+12rem)] shrink-0 md:flex">
        <div className="flex w-(--rail-width) shrink-0 flex-col border-r border-white/10 bg-rail px-1 py-4">
          <div className="my-auto flex w-full flex-col gap-1">
            <RailSkeleton items={5} />
          </div>
          <div className="flex w-full flex-col gap-1 border-t border-white/10 pt-2">
            {/* Аватарка сотрудника (RailAccount), «Доступы», «Клубы». */}
            <div className="flex w-full justify-center py-2">
              <Skeleton className="size-9 rounded-full bg-white/10" />
            </div>
            <RailSkeleton items={2} iconOnly />
            <div className="flex justify-center">
              <RailVersion />
            </div>
          </div>
        </div>
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="px-3 py-4">
            <Skeleton className="h-9 w-32 bg-white/10" />
          </div>
          <MenuSkeleton items={8} />
        </div>
      </div>
      <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden bg-canvas md:rounded-xl">
        <RoutePendingSkeleton />
        {/* Нижняя панель телефона (components/mobile-nav.tsx) — её болванка
            на том же месте, поверх страницы. */}
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 bottom-0 flex gap-2.5 px-3 pt-1.5 pb-[calc(0.5rem+env(safe-area-inset-bottom,0px))] md:hidden"
        >
          <div className="mobile-tabbar-surface h-14 flex-1 rounded-full" />
          <div className="mobile-tabbar-surface size-14 rounded-full" />
        </div>
      </div>
    </div>
  );
}
