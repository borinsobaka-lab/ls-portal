import { useRouterState } from "@tanstack/react-router";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { useActiveStudioId } from "@/hooks/use-active-studio";
import { useClubRequestsBadge } from "@/hooks/use-client-requests";
import { useOpenBugReports } from "@/hooks/use-bug-reports";
import { useNotifUnread } from "@/lib/notifications/data";
import { useChatUnread } from "@/lib/chats/data";
import { useTaskCounters } from "@/lib/tasks/data";
import { useCalCounters } from "@/lib/calendar/data";
import { canOpenRail } from "@/lib/admin-access";
import {
  ADMIN_SECTIONS,
  MANAGE_GROUPS,
  SECTIONS,
  canOpenPath,
  canOpenSection,
  railSectionKey,
  type RailSection,
} from "@/lib/nav-sections";

/** Что считает счётчик раздела — для aria-label ссылки. */
const BADGE_LABELS: Record<string, string> = {
  academy: "ждут внимания",
  dev: "новых заявок на доработки",
  notifications: "непрочитанных",
  chats: "чатов с новыми сообщениями",
  tasks: "задач ждут внимания",
};

export type RailEntry = { section: RailSection; badge?: number };

/**
 * Разделы рейки, открытые человеку, со счётчиками: рабочие (`main`) и нижние
 * (`admin` — «Уведомления», «Управление»). null — права ещё грузятся. Их же
 * показывает нижняя панель телефона (components/mobile-nav.tsx).
 */
export function useRailEntries(): {
  activeKey: ReturnType<typeof railSectionKey>;
  main: RailEntry[] | null;
  admin: RailEntry[] | null;
} {
  const pathname = useRouterState({ select: (router) => router.location.pathname });
  const activeKey = railSectionKey(pathname);
  const access = useAdminAccess();
  const studioId = useActiveStudioId();
  const openRequests = useClubRequestsBadge();
  // Новые заявки на доработки (статус «Новое») — на «Разработке».
  const openBugReports = useOpenBugReports(canOpenSection(access, "dev"));
  const unreadNotifs = useNotifUnread();
  // Разделы в разработке — только тем, кому открыты (фокус-группе).
  const unreadChats = useChatUnread(canOpenSection(access, "chats")).chats;
  const taskBadge = useTaskCounters(canOpenSection(access, "tasks")).badge;
  const calendarBadge = useCalCounters(canOpenSection(access, "calendar")).invites;

  if (!access) return { activeKey, main: null, admin: null };

  // Разделы, закрытые сотруднику в «Доступах», не показываем; заготовки без
  // url — как есть. «Клуб» виден, если открыт раздел рейки, — даже когда
  // в активной студии ему не открыт ни один пункт (студию можно сменить), —
  // или «Сотрудники»: они в меню клуба.
  const visible = (section: RailSection) =>
    !section.url ||
    (section.key === "club"
      ? canOpenSection(access, "club") &&
        (canOpenPath(access, null, section.url) || canOpenRail(access, "staff"))
      : canOpenPath(access, studioId, section.url));

  // «Управление» ведёт на первую открытую страницу своего меню: не
  // владельцу «Знания» и «Доступы» закрыты, остаются «Клубы».
  const withUrl = (section: RailSection): RailSection => {
    if (section.key !== "manage") return section;
    const url = MANAGE_GROUPS.flatMap((g) => g.items.map((i) => i.url)).find((u) =>
      canOpenPath(access, studioId, u),
    );
    return { ...section, url: url ?? section.url };
  };

  const badgeOf = (key: RailSection["key"]) =>
    key === "club"
      ? openRequests
      : key === "academy"
        ? (access.academy?.my_open ?? 0) +
          (access.academy?.to_review ?? 0) +
          (access.academy?.new_completions ?? 0)
        : key === "dev"
          ? openBugReports
          : key === "notifications"
            ? unreadNotifs
            : key === "chats"
              ? unreadChats
              : key === "tasks"
                ? taskBadge
                : key === "calendar"
                  ? calendarBadge
                  : undefined;

  const entries = (sections: RailSection[]) =>
    sections
      .map(withUrl)
      .filter(visible)
      .map((section) => ({ section, badge: badgeOf(section.key) }));
  return { activeKey, main: entries(SECTIONS), admin: entries(ADMIN_SECTIONS) };
}

/** Что считает счётчик раздела — для aria-label ссылки. */
export function railBadgeLabel(key: string): string {
  return BADGE_LABELS[key] ?? "новых заявок";
}
