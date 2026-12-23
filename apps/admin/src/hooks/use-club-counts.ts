import { useMemo } from "react";

import { useActiveStudioId } from "@/hooks/use-active-studio";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { useSectionStudios } from "@/hooks/use-section-studios";
import { canOpenClubSection } from "@/lib/admin-access";
import { clubsOpen } from "@/lib/launch";
import { useClubCounts, type ClubCounts, type ClubScope } from "@/lib/shell/counts";

/**
 * Счётчики меню клуба и рейки: неотработанная «Обратная связь» и комментарии
 * о тренерах на модерации, заявки клиентов, непрочитанные ответы NPS. Одним
 * запросом со счётчиками каркаса (часть `club` — lib/shell/counts.ts), а не
 * четырьмя своими таймерами; обновляются событием из базы.
 *
 * Считаются клубы раздела — как на его странице (решение владельца
 * 2026-10-19): все клубы, где сотруднику открыт раздел. Раздел закрыт в
 * активном клубе — его счётчик 0, как и раньше.
 */
export function useClubBadges(): ClubCounts {
  const studioId = useActiveStudioId();
  const access = useAdminAccess();
  const feedback = useSectionStudios("feedback");
  const nps = useSectionStudios("nps");
  const requests = useSectionStudios("requests");
  const open = !!access && clubsOpen(access);
  const can = (key: "feedback" | "nps" | "requests") =>
    open && canOpenClubSection(access, studioId, key);
  const canFeedback = can("feedback");
  const canNps = can("nps");
  const canRequests = can("requests");

  const scope = useMemo<ClubScope | null>(() => {
    const ids = (studios: typeof feedback) => (studios ?? []).map((s) => s.id);
    const out: ClubScope = {};
    if (canFeedback && feedback) out.feedback = ids(feedback);
    if (canNps && nps) out.nps = ids(nps);
    if (canRequests && requests?.length) out.requests = ids(requests);
    return Object.keys(out).length ? out : null;
  }, [canFeedback, canNps, canRequests, feedback, nps, requests]);

  return useClubCounts(scope);
}
