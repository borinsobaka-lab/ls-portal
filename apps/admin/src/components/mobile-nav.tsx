/**
 * Нижняя панель портала на телефоне (решение владельца 2026-12-17: раньше
 * разделы открывались кнопкой меню в верхнем углу — до неё не дотянуться
 * одной рукой). Пять кнопок: четыре раздела (lib/mobile-nav.ts — у
 * фокус-группы «Чаты», «Задачи», «Календарь», «База знаний») и «Меню».
 *
 * - Нажатие на другой раздел — переход в него; на раздел, где человек уже
 *   стоит, — меню раздела шторкой снизу (папки чатов, дерево базы знаний,
 *   фильтры календаря — `MobileSidebar` в ui/sidebar.tsx, то же меню, что на
 *   компьютере справа от рейки). У такой кнопки — стрелка вверх.
 * - «Меню» — шторка с остальными разделами (счётчики как в рейке), кто
 *   вошёл и «Выйти», версия портала. Раздел, в котором стоишь, подсвечен:
 *   нажатие на него — его меню.
 * - Панели нет с md (там рейка), в открытом чате (`useHideBottomNav` —
 *   у переписки своя шапка «Назад» и поле ввода) и пока открыта клавиатура
 *   (курсор в поле ввода на сенсорном экране).
 */
import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { ChevronUp } from "lucide-react";

import { useAccountSignOut } from "@/hooks/use-account-sign-out";
import { railBadgeLabel, useRailEntries, type RailEntry } from "@/hooks/use-rail-entries";
import { HamburgerMenu } from "@/components/nav-icons";
import { PREVIEW_ICON_CLASS } from "@/components/preview-mark";
import { StudioSwitcher } from "@/components/studio-switcher";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { useSidebar } from "@/components/ui/sidebar";
import { CountBadge } from "@/components/ui/status-chip";
import { avatarStyle } from "@/lib/avatar-color";
import { useBottomNavHiddenByPage } from "@/lib/bottom-nav-store";
import { initials } from "@/lib/format";
import { CLUBS_HIDDEN } from "@/lib/launch";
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
        "w-full truncate px-0.5 text-center leading-tight",
        // «Уведомления», «База знаний» — мельче, иначе обрезаются на 360px.
        text.length > 10 ? "text-[10px] tracking-tight" : "text-[11px]",
        active ? "font-semibold text-white" : "font-medium text-white/65",
      )}
    >
      {text}
    </span>
  );
}

function TabBadge({ count }: { count?: number }) {
  if (!count) return null;
  return (
    <CountBadge
      count={count}
      aria-hidden
      className="absolute -top-1.5 -right-3 min-w-4 px-1 leading-4 ring-2 ring-rail"
    />
  );
}

export function MobileTabBar() {
  const { activeKey, main, admin } = useRailEntries();
  const { setOpenMobile } = useSidebar();
  const hiddenByPage = useBottomNavHiddenByPage();
  const typing = useTypingOnTouch();
  const [moreOpen, setMoreOpen] = useState(false);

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

  if (hiddenByPage) return null;

  return (
    <>
      <nav
        aria-label="Разделы"
        data-mobile-tabbar=""
        className={cn(
          "shrink-0 border-t border-white/10 bg-rail px-1 pb-[env(safe-area-inset-bottom)] md:hidden",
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
                  aria-label={active ? `${aria} — меню раздела` : aria}
                  className={TAB_CLASS}
                  onClick={(e) => {
                    if (bottomNavTapAction(key, activeKey) === "section-menu") {
                      e.preventDefault();
                      openSectionMenu();
                    }
                  }}
                >
                  <span
                    className={cn(
                      "relative inline-flex items-center justify-center rounded-full px-3 py-0.5 text-white",
                      active && "bg-white/12",
                    )}
                  >
                    <SectionIcon section={section} active={active} />
                    <TabBadge count={badge} />
                    {/* Повторное нажатие открывает меню раздела — подсказка стрелкой. */}
                    {active && (
                      <ChevronUp
                        aria-hidden
                        className="absolute -top-2 left-1/2 size-3 -translate-x-1/2 text-white/60"
                      />
                    )}
                  </span>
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
              <span
                className={cn(
                  "relative inline-flex items-center justify-center rounded-full px-3 py-0.5 text-white",
                  moreActive && "bg-white/12",
                )}
              >
                <HamburgerMenu active={moreActive} className="size-6" />
                {moreBadge && (
                  <span
                    aria-hidden
                    className="absolute top-0 right-2 size-2.5 rounded-full bg-destructive ring-2 ring-rail"
                  />
                )}
              </span>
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
                        "line-clamp-2 w-full text-center text-xs leading-tight hyphens-manual",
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

          {/* Пока клубы скрыты (lib/launch.ts), выбора клуба нет. */}
          {!CLUBS_HIDDEN && (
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
