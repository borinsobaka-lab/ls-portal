import { useRouterState } from "@tanstack/react-router";

import { useAdminAccess } from "@/hooks/use-admin-access";
import { clubsOpen } from "@/lib/launch";
import { railSectionKey } from "@/lib/nav-sections";

/** Открыты ли человеку разделы клубов (в разработке — lib/launch.ts). */
export function useClubsOpen(): boolean {
  return clubsOpen(useAdminAccess());
}

/**
 * Шапка клуба — поиск клиента, «Рабочий день», выбор клуба — только в
 * разделах «Клуб» и «Мобильное приложение» и только тем, кому они открыты;
 * у остальных страниц портала (общих для сети) в шапке только заголовок.
 */
export function useClubHeader(): boolean {
  const open = useClubsOpen();
  const section = useRouterState({ select: (s) => railSectionKey(s.location.pathname) });
  return open && (section === "club" || section === "app");
}
