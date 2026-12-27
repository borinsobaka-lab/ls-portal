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
 *   (`tabbar-glow` в styles.css), с маленьким шевроном вверх. Подложка одна
 *   на панель и переезжает к нажатому разделу (`TabGlow`, решение владельца
 *   2026-12-27).
 * - Нажатие на другой раздел — переход в него; на раздел, где человек уже
 *   стоит, — меню раздела шторкой снизу (папки чатов, дерево базы знаний,
 *   фильтры календаря — `MobileSidebar` в ui/sidebar.tsx, то же меню, что на
 *   компьютере справа от рейки).
 * - Нажатый раздел подсвечивается сразу (`setTappedSection`). Полоса
 *   «Раздел в разработке» — не здесь, под шапкой страницы (preview-mark.tsx).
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
import { PreviewDot } from "@/components/preview-mark";
import { useSidebar } from "@/components/ui/sidebar";
import { useRootFlag } from "@/hooks/use-root-flag";
import { CountBadge } from "@/components/ui/status-chip";
import {
  setTappedSection,
  useBottomNavHiddenByPage,
  useTappedSection,
} from "@/lib/bottom-nav-store";
import { bottomNavKeys, bottomNavTapAction, isTextEntry, moreNavKeys } from "@/lib/mobile-nav";
import { isPreviewSection, type RailSection, type RailSectionKey } from "@/lib/nav-sections";
import { cn } from "@/lib/utils";

/**
 * Курсор в поле страницы на сенсорном экране — значит, открыта клавиатура.
 * Поля окон не в счёт: панель и так под окном, а её уход менял бы запас снизу
 * (--mobile-tabbar-h) — стили всей страницы посреди выезда окна.
 */
function useTypingOnTouch(): boolean {
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    if (!window.matchMedia("(pointer: coarse)").matches) return;
    const update = () => {
      const el = document.activeElement as HTMLElement | null;
      setTyping(isTextEntry(el) && !el?.closest("[data-dialog-content]"));
    };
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

/**
 * Подложка активного раздела — одна на все кнопки: при переключении едет к
 * новому разделу. Кнопки равной ширины, поэтому место считается без замеров,
 * двигается только transform (не дёргается, пока рисуется новая страница).
 * Открыт раздел не из панели — гаснет на месте и оттуда же поедет дальше.
 */
function TabGlow({ keys, activeKey }: { keys: RailSectionKey[]; activeKey: RailSectionKey }) {
  const shown = keys.includes(activeKey);
  const [lastKey, setLastKey] = useState<RailSectionKey | null>(shown ? activeKey : null);
  if (shown && lastKey !== activeKey) setLastKey(activeKey);
  const index = lastKey ? keys.indexOf(lastKey) : -1;
  if (index < 0) return null;
  return (
    <span
      aria-hidden
      data-tab-glow=""
      className={cn(
        "tabbar-glow pointer-events-none absolute inset-y-0 left-0 rounded-full transition-[transform,opacity] duration-350 ease-window will-change-transform motion-reduce:transition-none",
        !shown && "opacity-0",
      )}
      style={{ width: `${100 / keys.length}%`, transform: `translateX(${index * 100}%)` }}
    />
  );
}

export function MobileTabBar() {
  const { activeKey: routeKey, main, admin } = useRailEntries();
  const { openMobile: menuOpen, setOpenMobile } = useSidebar();
  const hiddenByPage = useBottomNavHiddenByPage();
  const typing = useTypingOnTouch();
  // Панель на экране — запас под неё (--mobile-tabbar-h в styles.css).
  useRootFlag("tabbar", !hiddenByPage && !typing);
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

  // Панель — поверх рабочей области (она `relative` в каркасе
  // _authenticated/route.tsx); нажатия мимо кнопок проходят к странице.
  const floating = (children: ReactNode) => (
    <div className="pointer-events-none absolute inset-x-0 bottom-0 z-30 flex flex-col md:hidden">
      {children}
    </div>
  );

  if (hiddenByPage) return null;

  return (
    <>
      {floating(
        <>
          <nav
            aria-label="Разделы"
            data-mobile-tabbar=""
            className={cn(
              "mobile-tabbar pointer-events-none shrink-0 px-3 pt-1.5 pb-[calc(0.5rem+env(safe-area-inset-bottom))] md:hidden",
              typing && "hidden",
            )}
          >
            <div className="flex h-14 items-stretch gap-2.5">
              <div className="mobile-tabbar-surface pointer-events-auto isolate flex min-w-0 flex-1 overflow-hidden rounded-full p-1">
                <div className="relative flex min-w-0 flex-1 items-stretch">
                  {entries && <TabGlow keys={barKeys} activeKey={activeKey} />}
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
                          className={TAB_CLASS}
                          onClick={(e) => {
                            if (bottomNavTapAction(key, activeKey) === "section-menu") {
                              e.preventDefault();
                              openSectionMenu();
                            } else {
                              setTappedSection(key);
                            }
                          }}
                        >
                          {/* Иконка уступает место шеврону сдвигом — вместе с подложкой. */}
                          <span
                            className={cn(
                              "relative inline-flex text-foreground transition-transform duration-350 ease-window motion-reduce:transition-none",
                              active && "-translate-x-[9px]",
                            )}
                          >
                            <SectionIcon
                              section={section}
                              active={active}
                              className={active ? undefined : "opacity-75"}
                            />
                            {isPreviewSection(key) && <PreviewDot className="ring-background" />}
                            <TabBadge count={badge} left={active} />
                            <ChevronUp
                              aria-hidden
                              className={cn(
                                "absolute top-1/2 left-full ml-1 size-3.5 -translate-y-1/2 text-foreground/60 transition-opacity duration-200 motion-reduce:transition-none",
                                !active && "opacity-0",
                              )}
                              strokeWidth={3}
                            />
                          </span>
                        </Link>
                      );
                    })}
                </div>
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
