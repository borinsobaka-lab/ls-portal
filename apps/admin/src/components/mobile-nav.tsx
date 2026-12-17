/**
 * Нижняя панель портала на телефоне (решение владельца 2026-12-17: раньше
 * разделы открывались кнопкой меню в верхнем углу — до неё не дотянуться
 * одной рукой). Пять кнопок: четыре раздела (lib/mobile-nav.ts — у
 * фокус-группы «Чаты», «Задачи», «Календарь», «База знаний») и «Меню».
 *
 * - Нажатие на другой раздел — переход в него; на раздел, где человек уже
 *   стоит, — меню раздела шторкой снизу (папки чатов, дерево базы знаний,
 *   фильтры календаря — `MobileSidebar` в ui/sidebar.tsx, то же меню, что на
 *   компьютере справа от рейки). У такой кнопки — светлая подложка с белым
 *   шевроном вверх (`TabPill`).
 * - Над панелью — полоса «Раздел в разработке» тестового раздела (одна на
 *   портал; у страниц она только с md). Нажатый раздел подсвечивается сразу,
 *   полоса — вместе с ним (`setTappedSection`).
 * - «Меню» — шторка с остальными разделами (счётчики как в рейке), кто
 *   вошёл и «Выйти», версия портала. Раздел, в котором стоишь, подсвечен:
 *   нажатие на него — его меню.
 * - Панели нет с md (там рейка), в открытом чате (`useHideBottomNav` —
 *   у переписки своя шапка «Назад» и поле ввода) и пока открыта клавиатура
 *   (курсор в поле ввода на сенсорном экране).
 */
import { useEffect, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { ChevronUp } from "lucide-react";

import { useAccountSignOut } from "@/hooks/use-account-sign-out";
import { railBadgeLabel, useRailEntries, type RailEntry } from "@/hooks/use-rail-entries";
import { HamburgerMenu } from "@/components/nav-icons";
import { PREVIEW_ICON_CLASS, PreviewStripe } from "@/components/preview-mark";
import { StudioSwitcher } from "@/components/studio-switcher";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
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

function SectionIcon({
  section,
  active,
  className,
}: {
  section: RailSection;
  active: boolean;
  className?: string;
}) {
  return (
    <section.icon
      active={active}
      className={cn(
        "size-6",
        isPreviewSection(section.key) ? PREVIEW_ICON_CLASS : section.iconClass,
        className,
      )}
    />
  );
}

const TAB_CLASS =
  "relative flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-xl pt-1.5 pb-1 outline-none select-none focus-visible:ring-2 focus-visible:ring-white/40 active:bg-white/10 [-webkit-tap-highlight-color:transparent]";

function TabLabel({ text, active }: { text: string; active: boolean }) {
  return (
    <span
      className={cn(
        // Все подписи — одного размера, 12px (решения владельца 2026-12-17:
        // мелкая только «База знаний» смотрелась хуже, 14px — крупно); не
        // влезла — троеточие. Не text-xs: на телефоне он 14px (styles.css).
        "w-full truncate px-0.5 text-center text-[0.75rem] leading-tight",
        active ? "font-semibold text-white" : "font-medium text-white/65",
      )}
    >
      {text}
    </span>
  );
}

/** Счётчик у иконки; у раздела, где стоишь, — слева: справа шеврон меню. */
function TabBadge({ count, left = false }: { count?: number; left?: boolean }) {
  if (!count) return null;
  return (
    <CountBadge
      count={count}
      aria-hidden
      className={cn(
        "absolute -top-1.5 min-w-4 px-1 leading-4 ring-2 ring-(--mobile-tabbar-bg)",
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
  const stripe = isPreviewSection(activeKey) && (
    <PreviewStripe bar className={cn("md:hidden", typing && "hidden")} />
  );

  if (hiddenByPage) return stripe || null;

  return (
    <>
      {stripe}
      <nav
        aria-label="Разделы"
        data-mobile-tabbar=""
        className={cn(
          "mobile-tabbar shrink-0 border-t border-transparent px-1 pb-[env(safe-area-inset-bottom)] md:hidden",
          typing && "hidden",
        )}
      >
        <div className="flex h-14 items-stretch gap-0.5">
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
                  <TabPill active={active} menu={active}>
                    <span className="relative inline-flex">
                      <SectionIcon section={section} active={active} />
                      <TabBadge count={badge} left={active} />
                    </span>
                  </TabPill>
                  <TabLabel text={label} active={active} />
                </Link>
              );
            })}
          {entries && (
            <button
              type="button"
              aria-haspopup="dialog"
              aria-expanded={moreOpen}
              aria-label={moreBadge ? "Меню, есть новое" : "Меню"}
              className={TAB_CLASS}
              onClick={() => setMoreOpen(true)}
            >
              <TabPill active={moreActive}>
                <span className="relative inline-flex">
                  <HamburgerMenu active={moreActive} className="size-6" />
                  {moreBadge && (
                    <span
                      aria-hidden
                      className="absolute -top-0.5 -right-1 size-2.5 rounded-full bg-destructive ring-2 ring-(--mobile-tabbar-bg)"
                    />
                  )}
                </span>
              </TabPill>
              <TabLabel text="Меню" active={moreActive} />
            </button>
          )}
        </div>
      </nav>
      <MoreSheet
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
 * Подложка иконки. У раздела, где стоишь, — светлая «кнопка» с шевроном
 * вверх справа от иконки: повторное нажатие открывает меню раздела
 * (замечание владельца 2026-12-17: бледную стрелку над иконкой не замечали).
 */
function TabPill({
  active,
  menu = false,
  children,
}: {
  active: boolean;
  menu?: boolean;
  children: ReactNode;
}) {
  return (
    <span
      className={cn(
        "relative inline-flex h-8 items-center justify-center gap-0.5 rounded-full px-3 text-white",
        active && "bg-white/15",
        menu && "pr-1.5 pl-2.5 ring-1 ring-white/25",
      )}
    >
      {children}
      {menu && (
        <span
          aria-hidden
          className="inline-flex size-4 items-center justify-center rounded-full bg-white text-(--mobile-tabbar-bg)"
        >
          <ChevronUp className="size-3" strokeWidth={3} />
        </span>
      )}
    </span>
  );
}

/** Шторка «Меню»: остальные разделы плитками, кто вошёл, выход, версия. */
function MoreSheet({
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
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent
          side="bottom"
          // Фокус — на саму шторку, не на крестик (иначе на нём сразу кольцо).
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            (e.currentTarget as HTMLElement | null)?.focus();
          }}
          className="max-h-[calc(var(--app-height,100dvh)*0.88)] overflow-y-auto overscroll-contain rounded-t-2xl p-0 pb-[env(safe-area-inset-bottom)] data-[state=closed]:duration-150 data-[state=open]:duration-200 md:hidden"
        >
          <SheetTitle className="sr-only">Меню</SheetTitle>
          <SheetDescription className="sr-only">Разделы портала и выход</SheetDescription>
          <div className="mx-auto mt-2 h-1 w-10 rounded-full bg-muted-foreground/25" aria-hidden />
          {/* Кто вошёл — сверху, справа «Выйти». */}
          <div className="flex items-center gap-3 border-b px-4 pt-3 pb-4 pr-12">
            <Avatar className="size-10">
              {src && <AvatarImage src={src} alt={name} className="object-cover" />}
              <AvatarFallback className="text-sm font-semibold" style={avatarStyle(name)}>
                {initials(name, "?")}
              </AvatarFallback>
            </Avatar>
            <div className="min-w-0 flex-1">
              <div className="truncate font-semibold">{name || "Сотрудник"}</div>
              <div className="text-xs text-muted-foreground">Версия портала {runningVersion()}</div>
            </div>
          </div>

          {entries.length > 0 && (
            <ul className="grid grid-cols-4 gap-1 px-2 py-3" aria-label="Разделы">
              {entries.map(({ section, badge }) => {
                const active = section.key === activeKey;
                const label = plainTitle(section);
                const tile = (
                  <>
                    <span
                      className={cn(
                        "relative inline-flex size-12 items-center justify-center rounded-2xl text-white",
                        // Иконки рейки — светлые (на тёмном); здесь — на тёмной плашке.
                        active ? "bg-primary ring-2 ring-brand" : "bg-rail",
                      )}
                    >
                      <SectionIcon section={section} active={active} />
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
                        "line-clamp-2 w-full text-center text-[0.75rem] leading-tight hyphens-manual",
                        active ? "font-semibold" : "text-foreground/80",
                      )}
                    >
                      {section.title}
                    </span>
                  </>
                );
                const tileClass =
                  "flex w-full flex-col items-center gap-1.5 rounded-xl px-1 py-2 outline-none focus-visible:ring-2 focus-visible:ring-ring active:bg-muted";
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
            <div className="border-t px-4 py-3">
              <StudioSwitcher triggerClassName="w-full" />
            </div>
          )}
          <div className="border-t px-4 py-3">
            <Button
              variant="outline"
              className="w-full"
              onClick={() => {
                onOpenChange(false);
                void handleSignOut();
              }}
            >
              Выйти из аккаунта
            </Button>
          </div>
        </SheetContent>
      </Sheet>
      {confirmDialog}
    </>
  );
}
