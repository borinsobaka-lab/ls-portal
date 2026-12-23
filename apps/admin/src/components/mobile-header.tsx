import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { Bell, RefreshCw } from "lucide-react";

import { CountBadge } from "@/components/ui/status-chip";
import { PreviewStripeHere } from "@/components/preview-mark";
import { AccountAvatar, useAccountDialog } from "@/components/rail-account";
import { NOTIFICATIONS_URL } from "@/lib/nav-sections";
import { useNotifUnread } from "@/lib/notifications/data";
import { cn } from "@/lib/utils";

/**
 * Шапка раздела на телефоне (до md; решение владельца 2026-12-19, по образцу
 * ClickUp): серая часть сверху — слева название раздела и сразу за ним
 * «Обновить» простой иконкой, справа колокольчик уведомлений с числом
 * непрочитанных и аватарка (окно «Мой аккаунт»); ниже, где нужно, —
 * поиск. Серая часть закреплена: содержимое раздела лежит на «листе» со
 * скруглённым верхом и при прокрутке наезжает на неё (AdminShell: шапка —
 * sticky внутри .admin-main, лист — `.admin-sheet` выше по z-index).
 */

/** Кнопка шапки — только иконка, без кружка-подложки. */
export const MOBILE_HEADER_ICON =
  "relative inline-flex size-10 shrink-0 items-center justify-center rounded-full text-foreground/80 outline-none transition-colors active:text-foreground focus-visible:ring-2 focus-visible:ring-ring [-webkit-tap-highlight-color:transparent] [&_svg]:size-6";

export function MobileHeader({
  title,
  refreshing,
  onRefresh,
  extras,
  below,
  after,
  sticky = false,
}: {
  title: string;
  refreshing: boolean;
  onRefresh: () => void;
  /** Кнопки раздела слева от колокольчика (тема базы знаний, Kate…). */
  extras?: ReactNode;
  /** Вторая строка: поиск, переключатель баз. */
  below?: ReactNode;
  /** Своя строка без полей (переключатель баз знаний). */
  after?: ReactNode;
  /** Закреплена в прокрутке рабочей области (лист наезжает на неё). */
  sticky?: boolean;
}) {
  return (
    <header
      className={cn(
        "mobile-header shrink-0 bg-mobile-header text-foreground md:hidden",
        sticky && "sticky top-0 z-0 pb-3",
      )}
    >
      <div className="flex h-14 items-center gap-1 pr-2 pl-4">
        <h1
          className="min-w-0 truncate text-xl leading-tight font-semibold text-foreground/75"
          title={title}
        >
          {title}
        </h1>
        <button
          type="button"
          className={cn(MOBILE_HEADER_ICON, "-ml-1 size-8 [&_svg]:size-4")}
          aria-label={refreshing ? "Обновляется…" : "Обновить"}
          aria-busy={refreshing}
          disabled={refreshing}
          onClick={onRefresh}
        >
          <RefreshCw className={cn("text-muted-foreground", refreshing && "animate-spin")} />
        </button>
        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          {extras}
          <NotificationsBell />
          <AccountButton />
        </div>
      </div>
      {below && <div className="flex items-center gap-2 px-3 pb-3">{below}</div>}
      {after && <div className="[&>*]:border-t-0 [&>*]:pt-0 [&>*]:pb-3">{after}</div>}
      <PreviewStripeHere />
    </header>
  );
}

function NotificationsBell() {
  const unread = useNotifUnread();
  const label = unread > 0 ? `Уведомления, непрочитанных: ${unread}` : "Уведомления";
  return (
    <Link to={NOTIFICATIONS_URL} className={MOBILE_HEADER_ICON} aria-label={label} title={label}>
      <Bell />
      {unread > 0 && (
        <CountBadge
          count={unread}
          className="pointer-events-none absolute -top-0.5 -right-0.5 ring-2 ring-mobile-header"
        />
      )}
    </Link>
  );
}

/** Аватарка — окно «Мой аккаунт» (сведения, фото, уведомления, выход). */
function AccountButton() {
  const { name, src, open, dialog } = useAccountDialog();
  return (
    <>
      <button
        type="button"
        onClick={open}
        className="ml-1 inline-flex size-10 shrink-0 items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring [-webkit-tap-highlight-color:transparent]"
        aria-label={name ? `Мой аккаунт: ${name}` : "Мой аккаунт"}
      >
        <AccountAvatar name={name} src={src} className="size-9" />
      </button>
      {dialog}
    </>
  );
}
