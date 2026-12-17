/**
 * Нижняя панель портала на телефоне (решение владельца 2026-12-17: раньше
 * разделы открывались кнопкой меню в верхнем углу — до неё не дотянуться
 * одной рукой). Вид — «нежный» (решение владельца 2026-12-17, по образцу
 * мобильного приложения ClickUp): белая «таблетка» с четырьмя иконками
 * разделов, плавающая поверх страницы (страница прокручивается под ней,
 * запас снизу — `.admin-main` в styles.css) (lib/mobile-nav.ts — у фокус-группы «Чаты», «Задачи»,
 * «Календарь», «База знаний») и отдельная круглая кнопка «Меню» справа.
 *
 * - Раздел, где стоишь, — на подложке с разноцветным свечением, как в рейке
 *   (`tabbar-glow` в styles.css), с маленьким шевроном вверх.
 * - Нажатие на другой раздел — переход в него; на раздел, где человек уже
 *   стоит, — меню раздела шторкой снизу (папки чатов, дерево базы знаний,
 *   фильтры календаря — `MobileSidebar` в ui/sidebar.tsx, то же меню, что на
 *   компьютере справа от рейки).
 * - Над панелью — полоса «Раздел в разработке» тестового раздела (одна на
 *   портал; у страниц она только с md). Нажатый раздел подсвечивается сразу,
 *   полоса — вместе с ним (`setTappedSection`).
 * - «Меню» — всплывающее окно над панелью: остальные разделы плитками
 *   (счётчики как в рейке), кто вошёл и «Выйти», версия портала. Раздел, в
 *   котором стоишь, обведён: нажатие на него — его меню.
 * - Панели нет с md (там рейка), в открытом чате (`useHideBottomNav` —
 *   у переписки своя шапка «Назад» и поле ввода) и пока открыта клавиатура
 *   (курсор в поле ввода на сенсорном экране).
 */
import { useEffect, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { ChevronUp, X } from "lucide-react";

import { useAccountSignOut } from "@/hooks/use-account-sign-out";
import { railBadgeLabel, useRailEntries, type RailEntry } from "@/hooks/use-rail-entries";
import { PreviewDot, PreviewStripe } from "@/components/preview-mark";
import { StudioSwitcher } from "@/components/studio-switcher";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { useSidebar } from "@/components/ui/sidebar";
import { CountBadge } from "@/components/ui/status-chip";
import { avatarStyle } from "@/lib/avatar-color";
import {
  setTappedSection,
  useBottomNavHiddenByPage,
  useTappedSection,
} from "@/lib/bottom-nav-store";
import { initials } from "@/lib/format";
import { useClubsOpen } from "@/hooks/use-clubs-open";
import { bottomNavKeys, bottomNavTapAction, isTextEntry, moreNavKeys } from "@/lib/mobile-nav";
import { isPreviewSection, type RailSection, type RailSectionKey } from "@/lib/nav-sections";
import { runningVersion } from "@/lib/running-version";
import { cn } from "@/lib/utils";

/** Курсор в поле ввода на сенсорном экране — значит, открыта клавиатура. */
function useTypingOnTouch(): boolean {
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    if (!window.matchMedia("(pointer: coarse)").matches) return;
    const update = () => setTyping(isTextEntry(document.activeElement as HTMLElement | null));
    // focusout приходит раньше, чем фокус встаёт на следующее поле.
    const onOut = () => window.setTimeout(update, 0);
    document.addEventListener("focusin", update);
    document.addEventListener("focusout", onOut);
    return () => {
      document.removeEventListener("focusin", update);
      document.removeEventListener("focusout", onOut);
    };
  }, []);
  return typing;
}

/** Подпись раздела без мягких переносов рейки («Акаде­мия» → «Академия»). */
const plainTitle = (s: RailSection) => s.title.replaceAll("\u00AD", "");

/** Цвет иконки раздела в плитках «Меню». */
const TILE_COLOR: Record<RailSectionKey, string> = {
  dev: "text-amber-500",
  chats: "text-teal-500",
  tasks: "text-violet-500",
  calendar: "text-rose-500",
  dashboard: "text-purple-600",
  analytics: "text-fuchsia-600",
  club: "text-orange-500",
  app: "text-sky-500",
  scripts: "text-amber-600",
  kb: "text-blue-500",
  academy: "text-indigo-500",
  company: "text-cyan-600",
  notifications: "text-pink-500",
  manage: "text-slate-600 dark:text-slate-300",
};

function SectionIcon({
  section,
  active,
  className,
}: {
  section: RailSection;
  active: boolean;
  className?: string;
}) {
  return <section.icon active={active} className={cn("size-6", className)} />;
}

/** Иконка «Меню» — девять точек, как у окна приложений. */
function DotsGrid({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden className={className}>
      {[5, 12, 19].flatMap((y) =>
        [5, 12, 19].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r={2.1} />),
      )}
    </svg>
  );
}

const TAB_CLASS =
  "relative flex h-full min-w-0 flex-1 items-center justify-center rounded-full outline-none select-none focus-visible:ring-2 focus-visible:ring-ring [-webkit-tap-highlight-color:transparent]";

/** Счётчик у иконки; у раздела, где стоишь, — слева: справа шеврон меню. */
function TabBadge({ count, left = false }: { count?: number; left?: boolean }) {
  if (!count) return null;
  return (
    <CountBadge
      count={count}
      aria-hidden
      className={cn(
        "absolute -top-1.5 min-w-4 px-1 leading-4 ring-2 ring-background",
        left ? "-left-3" : "-right-3",
      )}
    />
  );
}

export function MobileTabBar() {
  const { activeKey: routeKey, main, admin } = useRailEntries();
  const { setOpenMobile } = useSidebar();
  const hiddenByPage = useBottomNavHiddenByPage();
  const typing = useTypingOnTouch();
  const [moreOpen, setMoreOpen] = useState(false);
  // Нажатый раздел — подсвечен сразу, до смены адреса (bottom-nav-store).
  const tapped = useTappedSection();
  useEffect(() => setTappedSection(null), [routeKey]);
  useEffect(() => {
    if (!tapped) return;
    // Переход не случился (закрытая страница, ошибка) — подсветка назад.
    const t = window.setTimeout(() => setTappedSection(null), 4000);
    return () => window.clearTimeout(t);
  }, [tapped]);
  const activeKey = (tapped as RailSectionKey | null) ?? routeKey;

  // Права ещё грузятся — пустая панель той же высоты (страница не прыгает).
  const entries = main && admin ? [...main, ...admin] : null;
  const byKey = new Map<RailSectionKey, RailEntry>((entries ?? []).map((e) => [e.section.key, e]));
  const barKeys = bottomNavKeys(byKey.keys());
  const moreKeys = moreNavKeys([...byKey.keys()], barKeys);
  const more = moreKeys.map((k) => byKey.get(k)!);
  const moreActive = !barKeys.includes(activeKey) && moreKeys.includes(activeKey);
  const moreBadge = more.some((e) => !!e.badge);

  const openSectionMenu = () => {
    setMoreOpen(false);
    setOpenMobile(true);
  };

  // Полоса «Раздел в разработке» на телефоне — здесь, одна на портал, над
  // панелью (у страниц она с md): не пропадает и не появляется заново,
  // пока страница сменяет болванку.
  // Полоса — плашкой над панелью, тоже поверх страницы.
  const stripe = isPreviewSection(activeKey) && (
    <PreviewStripe
      bar
      className={cn(
        "pointer-events-auto mx-3 mb-1 rounded-xl border shadow-sm md:hidden",
        typing && "hidden",
      )}
    />
  );

  // Панель и полоса — поверх рабочей области (она `relative` в каркасе
  // _authenticated/route.tsx); нажатия мимо кнопок проходят к странице.
  const floating = (children: ReactNode) => (
    <div className="pointer-events-none absolute inset-x-0 bottom-0 z-30 flex flex-col md:hidden">
      {children}
    </div>
  );

  if (hiddenByPage) return stripe ? floating(stripe) : null;

  return (
    <>
      {floating(
        <>
          {stripe}
          <nav
            aria-label="Разделы"
            data-mobile-tabbar=""
            className={cn(
              "mobile-tabbar pointer-events-none shrink-0 px-3 pt-1.5 pb-[calc(0.5rem+env(safe-area-inset-bottom))] md:hidden",
              typing && "hidden",
            )}
          >
            <div className="flex h-14 items-stretch gap-2.5">
              <div className="mobile-tabbar-surface pointer-events-auto flex min-w-0 flex-1 items-stretch overflow-hidden rounded-full p-1">
                {entries &&
                  barKeys.map((key) => {
                    const { section, badge } = byKey.get(key)!;
                    const active = key === activeKey;
                    const label = plainTitle(section);
                    const aria = badge ? `${label}, ${railBadgeLabel(key)}: ${badge}` : label;
                    return (
                      <Link
                        key={key}
                        to={section.url ?? "/"}
                        aria-current={active ? "page" : undefined}
                        aria-label={active ? `${aria} — открыть меню раздела` : aria}
                        className={cn(TAB_CLASS, active && "tabbar-glow")}
                        onClick={(e) => {
                          if (bottomNavTapAction(key, activeKey) === "section-menu") {
                            e.preventDefault();
                            openSectionMenu();
                          } else {
                            setTappedSection(key);
                          }
                        }}
                      >
                        <span className="relative inline-flex items-center gap-1 text-foreground">
                          <span className="relative inline-flex">
                            <SectionIcon
                              section={section}
                              active={active}
                              className={active ? undefined : "opacity-75"}
                            />
                            {isPreviewSection(key) && <PreviewDot className="ring-background" />}
                            <TabBadge count={badge} left={active} />
                          </span>
                          {active && (
                            <ChevronUp
                              aria-hidden
                              className="size-3.5 text-foreground/60"
                              strokeWidth={3}
                            />
                          )}
                        </span>
                      </Link>
                    );
                  })}
              </div>
              {entries && (
                <button
                  type="button"
                  aria-haspopup="dialog"
                  aria-expanded={moreOpen}
                  aria-label={moreBadge ? "Меню, есть новое" : "Меню"}
                  className={cn(
                    "mobile-tabbar-surface pointer-events-auto relative inline-flex size-14 shrink-0 items-center justify-center rounded-full text-foreground outline-none select-none focus-visible:ring-2 focus-visible:ring-ring [-webkit-tap-highlight-color:transparent]",
                    (moreOpen || moreActive) && "tabbar-glow",
                  )}
                  onClick={() => setMoreOpen((v) => !v)}
                >
                  {moreOpen ? (
                    <X className="size-6" strokeWidth={2} />
                  ) : (
                    <DotsGrid className="size-6" />
                  )}
                  {moreBadge && !moreOpen && (
                    <span
                      aria-hidden
                      className="absolute top-3 right-3 size-2.5 rounded-full bg-destructive ring-2 ring-background"
                    />
                  )}
                </button>
              )}
            </div>
          </nav>
        </>,
      )}
      <MoreMenu
        open={moreOpen}
        onOpenChange={setMoreOpen}
        entries={more}
        activeKey={activeKey}
        onSectionMenu={openSectionMenu}
      />
    </>
  );
}

/**
 * Всплывающее «Меню» над панелью (как окно приложений ClickUp): остальные
 * разделы плитками, кто вошёл, клуб, выход. Нажатие мимо окна — в том числе
 * по панели — закрывает его.
 */
function MoreMenu({
  open,
  onOpenChange,
  entries,
  activeKey,
  onSectionMenu,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  entries: RailEntry[];
  activeKey: RailSectionKey;
  onSectionMenu: () => void;
}) {
  const { name, src, handleSignOut, confirmDialog } = useAccountSignOut();
  const clubs = useClubsOpen();
  return (
    <>
      <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
        <DialogPrimitive.Portal>
          {/* Затемнение — над панелью: сама панель остаётся яркой. */}
          <DialogPrimitive.Overlay className="fixed inset-x-0 top-0 bottom-(--mobile-tabbar-h,0px) z-50 bg-black/25 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0 md:hidden" />
          <DialogPrimitive.Content
            // Фокус — на само окно, не на первую плитку (иначе на ней кольцо).
            onOpenAutoFocus={(e) => {
              e.preventDefault();
              (e.currentTarget as HTMLElement | null)?.focus();
            }}
            className="fixed inset-x-3 bottom-[calc(var(--mobile-tabbar-h,0px)+0.25rem)] z-50 max-h-[calc(var(--app-height,100dvh)-var(--mobile-tabbar-h,0px)-4rem)] origin-bottom-right overflow-y-auto overscroll-contain rounded-[1.75rem] bg-background shadow-[0_8px_40px_rgb(0_0_0/0.18)] ring-1 ring-black/5 outline-none data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=open]:slide-in-from-bottom-2 md:hidden dark:ring-white/10"
          >
            <DialogPrimitive.Title className="sr-only">Меню</DialogPrimitive.Title>
            <DialogPrimitive.Description className="sr-only">
              Разделы портала и выход
            </DialogPrimitive.Description>

            {entries.length > 0 && (
              <ul className="grid grid-cols-3 gap-x-2 gap-y-3 px-3 pt-5 pb-3" aria-label="Разделы">
                {entries.map(({ section, badge }) => {
                  const active = section.key === activeKey;
                  const label = plainTitle(section);
                  const tile = (
                    <>
                      <span
                        className={cn(
                          "relative inline-flex size-16 items-center justify-center rounded-[1.25rem] bg-muted",
                          active && "tabbar-glow",
                        )}
                      >
                        <span className="relative inline-flex">
                          <SectionIcon
                            section={section}
                            active
                            className={cn("size-8", TILE_COLOR[section.key])}
                          />
                          {isPreviewSection(section.key) && <PreviewDot className="ring-muted" />}
                        </span>
                        {!!badge && (
                          <CountBadge
                            count={badge}
                            aria-hidden
                            className="absolute -top-1.5 -right-1.5 min-w-4 px-1 leading-4 ring-2 ring-background"
                          />
                        )}
                      </span>
                      <span
                        className={cn(
                          "line-clamp-2 w-full text-center text-[0.8125rem] leading-tight hyphens-manual",
                          active ? "font-semibold" : "text-foreground/75",
                        )}
                      >
                        {section.title}
                      </span>
                    </>
                  );
                  const tileClass =
                    "flex w-full flex-col items-center gap-2 rounded-2xl px-1 py-1.5 outline-none focus-visible:ring-2 focus-visible:ring-ring active:bg-muted/60 [-webkit-tap-highlight-color:transparent]";
                  const aria = badge ? `${label}, ${railBadgeLabel(section.key)}: ${badge}` : label;
                  return (
                    <li key={section.key}>
                      {active ? (
                        <button
                          type="button"
                          className={tileClass}
                          aria-label={`${aria} — меню раздела`}
                          aria-current="page"
                          onClick={onSectionMenu}
                        >
                          {tile}
                        </button>
                      ) : (
                        <Link
                          to={section.url ?? "/"}
                          className={tileClass}
                          aria-label={aria}
                          onClick={() => onOpenChange(false)}
                        >
                          {tile}
                        </Link>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}

            {/* Выбор клуба — тем, кому открыты разделы клубов (lib/launch.ts). */}
            {clubs && (
              <div className="px-4 pb-3">
                <StudioSwitcher triggerClassName="w-full" />
              </div>
            )}
            {/* Кто вошёл, версия и «Выйти» — внизу, у панели. */}
            <div className="mx-3 mb-3 flex items-center gap-3 rounded-2xl bg-muted/60 p-3">
              <Avatar className="size-10">
                {src && <AvatarImage src={src} alt={name} className="object-cover" />}
                <AvatarFallback className="text-sm font-semibold" style={avatarStyle(name)}>
                  {initials(name, "?")}
                </AvatarFallback>
              </Avatar>
              <div className="min-w-0 flex-1">
                <div className="truncate font-semibold">{name || "Сотрудник"}</div>
                <div className="text-xs text-muted-foreground">
                  Версия портала {runningVersion()}
                </div>
              </div>
              <Button
                variant="outline"
                size="sm"
                className="shrink-0 rounded-full"
                onClick={() => {
                  onOpenChange(false);
                  void handleSignOut();
                }}
              >
                Выйти
              </Button>
            </div>
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
      {confirmDialog}
    </>
  );
}
