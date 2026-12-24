/**
 * Меню портала на телефоне (решение владельца 2026-12-17, по образцу бокового
 * меню приложения «Лиги»): сверху — кто вошёл, под ним закреплена полоска
 * из двух половин — «Уведомления» со счётчиком и «Нашли ошибку?» (решение
 * владельца 2026-12-24, вместо плавающей кнопки на страницах), ниже — все открытые разделы
 * строками (иконка на плашке, название, счётчик, шеврон). Нажатие на раздел
 * раскрывает его подразделы прямо в списке — то же меню второго уровня, что
 * на компьютере справа от рейки (`renderMenu` из `AppSidebar`). Раздел, где
 * стоишь, раскрыт сразу. Открывают меню круглая кнопка «Меню» и повторное
 * нажатие на раздел в нижней панели, кнопка меню в шапке (`MobileSidebar` в
 * ui/sidebar.tsx). Внизу — «Выйти из аккаунта».
 */
import { useEffect, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { Bell, ChevronDown, LogOut } from "lucide-react";

import { BugReportButton } from "@/components/bug-report";
import { PreviewDot } from "@/components/preview-mark";
import { CountBadge } from "@/components/ui/status-chip";
import { AccountAvatar, useAccountDialog } from "@/components/rail-account";
import { useAccountSignOut } from "@/hooks/use-account-sign-out";
import { railBadgeLabel, useRailEntries } from "@/hooks/use-rail-entries";
import { NOTIFICATIONS_URL, isPreviewSection, type RailSectionKey } from "@/lib/nav-sections";
import { useNotifUnread } from "@/lib/notifications/data";
import { runningVersion } from "@/lib/running-version";
import { MenuSkeleton } from "@/components/skeletons";
import { cn } from "@/lib/utils";

/** Половина полоски под профилем. */
const QUICK_CLASS =
  "flex h-11 min-w-0 flex-1 items-center justify-center gap-2 px-2 text-sm font-medium text-white/85 outline-none select-none focus-visible:ring-2 focus-visible:ring-white/40 focus-visible:ring-inset active:bg-white/10 [-webkit-tap-highlight-color:transparent]";

export function MobileSectionsMenu({
  currentKey,
  renderMenu,
  onNavigate,
}: {
  currentKey: RailSectionKey;
  renderMenu: (key: RailSectionKey) => ReactNode;
  /** Перешли по ссылке — закрыть меню. */
  onNavigate: () => void;
}) {
  const { main, admin } = useRailEntries();
  const unread = useNotifUnread();
  const { handleSignOut, confirmDialog } = useAccountSignOut();
  const { name, src, open: openAccount, dialog } = useAccountDialog();
  const [expanded, setExpanded] = useState<Set<RailSectionKey>>(() => new Set([currentKey]));
  // Перешли в другой раздел — раскрыт он, остальные свёрнуты.
  useEffect(() => setExpanded(new Set([currentKey])), [currentKey]);

  const toggle = (key: RailSectionKey) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const entries = main && admin ? [...main, ...admin] : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Кто вошёл — как в шапке бокового меню образца; нажатие — «Мой аккаунт». */}
      <div className="shrink-0 pr-12 pb-2 pl-2">
        <button
          type="button"
          onClick={openAccount}
          aria-label={name ? `Мой аккаунт: ${name}` : "Мой аккаунт"}
          className="flex w-full items-center gap-3 rounded-xl px-2 py-1 text-left outline-none select-none focus-visible:ring-2 focus-visible:ring-white/40 active:bg-white/10 [-webkit-tap-highlight-color:transparent]"
        >
          <AccountAvatar name={name} src={src} className="size-11" />
          <span className="min-w-0 flex-1">
            <span className="block truncate font-semibold text-white">{name || "Сотрудник"}</span>
            <span className="block text-xs text-white/55">Версия портала {runningVersion()}</span>
          </span>
        </button>
      </div>
      {dialog}

      <div className="shrink-0 border-b border-white/10 px-2 pb-3">
        <div className="flex divide-x divide-white/10 overflow-hidden rounded-xl bg-white/[0.08]">
          <Link
            to={NOTIFICATIONS_URL}
            onClick={onNavigate}
            aria-label={unread > 0 ? `Уведомления, непрочитанных: ${unread}` : "Уведомления"}
            className={QUICK_CLASS}
          >
            <Bell aria-hidden className="size-5 shrink-0" />
            <span className="min-w-0 truncate">Уведомления</span>
            {unread > 0 && (
              <CountBadge count={unread} aria-hidden className="min-w-5 px-1.5 leading-5" />
            )}
          </Link>
          <BugReportButton variant="menu" className={QUICK_CLASS} />
        </div>
      </div>

      <nav aria-label="Разделы" className="sidebar-scroll min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {!entries && <MenuSkeleton />}
        {entries?.map(({ section, badge }) => {
          const key = section.key;
          const open = expanded.has(key);
          const current = key === currentKey;
          const title = section.title.replaceAll("\u00AD", "");
          return (
            <div key={key} className="border-b border-white/[0.07] last:border-b-0">
              <button
                type="button"
                aria-expanded={open}
                aria-label={badge ? `${title}, ${railBadgeLabel(key)}: ${badge}` : title}
                onClick={() => toggle(key)}
                className="flex w-full items-center gap-3 rounded-xl px-2 py-2.5 text-left outline-none select-none focus-visible:ring-2 focus-visible:ring-white/40 active:bg-white/10 [-webkit-tap-highlight-color:transparent]"
              >
                <span
                  className={cn(
                    "relative isolate inline-flex size-10 shrink-0 items-center justify-center rounded-xl text-white",
                    current ? "bg-white/[0.12]" : "bg-white/[0.08]",
                  )}
                >
                  {/* У открытого раздела — залитая иконка и разноцветное
                      свечение за ней, как в рейке (rail-glow). */}
                  <span className={cn("relative isolate inline-flex", current && "rail-glow")}>
                    <section.icon active={current} className={cn("size-5", section.iconClass)} />
                  </span>
                  {isPreviewSection(key) && (
                    <PreviewDot className="right-1 bottom-1 ring-sidebar" />
                  )}
                </span>
                <span
                  className={cn(
                    "min-w-0 flex-1 truncate text-base",
                    current ? "font-semibold text-white" : "font-medium text-white/85",
                  )}
                >
                  {title}
                </span>
                {!!badge && (
                  <CountBadge count={badge} aria-hidden className="min-w-5 px-1.5 leading-5" />
                )}
                <ChevronDown
                  aria-hidden
                  className={cn(
                    "size-4 shrink-0 text-white/50 transition-transform duration-200",
                    open && "rotate-180",
                  )}
                />
              </button>
              {/* Подразделы — на тоне темнее, как меню рядом с рейкой на
                  компьютере (решение владельца 2026-12-19). */}
              {open && (
                <div className="mx-1 mb-2 rounded-xl border border-white/[0.06] bg-rail p-1.5">
                  {renderMenu(key)}
                </div>
              )}
            </div>
          );
        })}
      </nav>

      <div className="shrink-0 border-t border-white/10 px-2 pt-2">
        <button
          type="button"
          onClick={handleSignOut}
          className="flex w-full items-center gap-3 rounded-xl px-2 py-2.5 text-left text-base font-medium text-white/85 outline-none select-none focus-visible:ring-2 focus-visible:ring-white/40 active:bg-white/10 [-webkit-tap-highlight-color:transparent]"
        >
          <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-xl bg-white/[0.08]">
            <LogOut aria-hidden className="size-5" />
          </span>
          Выйти из аккаунта
        </button>
      </div>
      {confirmDialog}
    </div>
  );
}
