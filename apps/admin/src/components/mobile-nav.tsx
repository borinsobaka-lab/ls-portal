/**
 * Нижняя панель портала на телефоне (решение владельца 2026-12-17: раньше
 * разделы открывались кнопкой меню в верхнем углу — до неё не дотянуться
 * одной рукой). Вид — «нежный» (решение владельца 2026-12-17, по образцу
 * мобильного приложения ClickUp): белая «таблетка» с четырьмя иконками
 * разделов (lib/mobile-nav.ts — у фокус-группы «Чаты», «Задачи»,
 * «Календарь», «База знаний») и отдельная круглая кнопка «Меню» справа
 * плавают поверх страницы (она прокручивается под ними, запас снизу —
 * `.admin-main` в styles.css).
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
 * - Круглая кнопка «Меню» открывает то же меню, что повторное нажатие на
 *   раздел: все разделы с раскрывающимися подразделами
 *   (`MobileSectionsMenu`; решение владельца 2026-12-17 — всплывающее белое
 *   окно с плитками убрано). Точка на кнопке — новое в разделах вне панели.
 * - Панели нет с md (там рейка), в открытом чате (`useHideBottomNav` —
 *   у переписки своя шапка «Назад» и поле ввода) и пока открыта клавиатура
 *   (курсор в поле ввода на сенсорном экране).
 */
import { useEffect, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { ChevronUp, X } from "lucide-react";

import { railBadgeLabel, useRailEntries, type RailEntry } from "@/hooks/use-rail-entries";
import { PreviewDot, PreviewStripe } from "@/components/preview-mark";
import { useSidebar } from "@/components/ui/sidebar";
import { CountBadge } from "@/components/ui/status-chip";
import {
  setTappedSection,
  useBottomNavHiddenByPage,
  useTappedSection,
} from "@/lib/bottom-nav-store";
import { bottomNavKeys, bottomNavTapAction, isTextEntry, moreNavKeys } from "@/lib/mobile-nav";
import { isPreviewSection, type RailSection, type RailSectionKey } from "@/lib/nav-sections";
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
  const { openMobile: menuOpen, setOpenMobile } = useSidebar();
  const hiddenByPage = useBottomNavHiddenByPage();
  const typing = useTypingOnTouch();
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

  const openSectionMenu = () => setOpenMobile(true);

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
                  aria-expanded={menuOpen}
                  aria-label={moreBadge ? "Меню, есть новое" : "Меню"}
                  className={cn(
                    "mobile-tabbar-surface pointer-events-auto relative inline-flex size-14 shrink-0 items-center justify-center rounded-full text-foreground outline-none select-none focus-visible:ring-2 focus-visible:ring-ring [-webkit-tap-highlight-color:transparent]",
                    (menuOpen || moreActive) && "tabbar-glow",
                  )}
                  onClick={() => setOpenMobile(!menuOpen)}
                >
                  {menuOpen ? (
                    <X className="size-6" strokeWidth={2} />
                  ) : (
                    <DotsGrid className="size-6" />
                  )}
                  {moreBadge && !menuOpen && (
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
    </>
  );
}
