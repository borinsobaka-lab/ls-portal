import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { supabase } from "@/integrations/supabase/client";
import { setActiveStudioId, useActiveStudioId } from "@/hooks/use-active-studio";
import { useStudios, type Studio } from "@/hooks/use-studios";
import { unwrap } from "@/lib/query";
import { studioTimeZone } from "@/lib/studio-time";
import {
  groupWorkday,
  studioNow,
  workdaySummary,
  type WorkdayCheck,
  type WorkdayData,
  type WorkdayItem,
  type WorkdaySection,
} from "@/lib/workday/logic";

/** Ключ кэша: ["workday", studioId, day]. После правки — invalidate ["workday"]. */
export const WORKDAY_KEY = "workday";

/**
 * Пункты клуба и отметки за сегодня. Отмечают несколько человек сразу —
 * раз в минуту и при возврате на вкладку список перезапрашивается.
 */
export function useWorkday(studioId: string | null, day: string) {
  return useQuery({
    queryKey: [WORKDAY_KEY, studioId, day],
    queryFn: async (): Promise<WorkdayData> => {
      const [sections, items, checks] = await Promise.all([
        unwrap<WorkdaySection[]>(
          supabase
            .from("workday_sections")
            .select("id, studio_id, title, sort_order")
            .eq("studio_id", studioId!),
        ),
        unwrap<WorkdayItem[]>(
          supabase
            .from("workday_items")
            .select(
              "id, studio_id, section_id, title, details, details_expanded, start_time, due_time, sort_order",
            )
            .eq("studio_id", studioId!),
        ),
        unwrap<WorkdayCheck[]>(
          supabase
            .from("workday_checks")
            .select("item_id, day, checked_by, checked_by_name, checked_at")
            .eq("studio_id", studioId!)
            .eq("day", day),
        ),
      ]);
      return { sections, items, checks };
    },
    enabled: !!studioId,
    staleTime: 30_000,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
    meta: { errorMessage: "Не удалось загрузить рабочий день" },
  });
}

export type WorkdayAdmin = { trainer_id: string; full_name: string; photo_url: string | null };

/**
 * Кто сегодня на смене в клубе — администраторы из «Графика» (admin_shifts)
 * на день клуба; RPC — смены читают только с разделом «Сотрудники».
 */
export function useWorkdayAdmins(studioId: string | null, day: string) {
  return useQuery({
    queryKey: [WORKDAY_KEY, studioId, day, "admins"],
    queryFn: () =>
      unwrap<WorkdayAdmin[]>(supabase.rpc("workday_admins_today", { p_studio: studioId! })),
    enabled: !!studioId,
    staleTime: 5 * 60_000,
    meta: { errorMessage: "Не удалось загрузить смену администратора" },
  });
}

/** Сейчас по часам клуба; обновляется раз в 30 секунд — «просрочено» загорается само. */
export function useStudioClock(tz: string) {
  const [at, setAt] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setAt(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  return useMemo(() => studioNow(tz, at), [tz, at]);
}

/**
 * Клуб «Рабочего дня» — клуб из шапки (выбор клуба справа): пункты у каждого
 * клуба свои и меняются вместе с ним (решение владельца 2026-10-26). В окне
 * клуб только подписан после даты (2026-11-03), меняют его в шапке.
 */
export function useWorkdayStudio(): {
  studios: Studio[];
  studio: Studio | null;
  setStudioId: (id: string) => void;
} {
  const { data: studios = [] } = useStudios();
  const activeId = useActiveStudioId();
  const studio = studios.find((s) => s.id === activeId) ?? studios[0] ?? null;
  return { studios, studio, setStudioId: setActiveStudioId };
}

/** Блоки, пункты и итог дня выбранного клуба — общий расчёт кнопки и панели. */
export function useWorkdayGroups(studio: Pick<Studio, "id" | "timezone"> | null) {
  const studioId = studio?.id ?? null;
  const now = useStudioClock(studioTimeZone(studio));
  const query = useWorkday(studioId, now.day);
  const groups = useMemo(
    () => (query.data ? groupWorkday(query.data, now.minutes) : []),
    [query.data, now.minutes],
  );
  return { query, now, groups, summary: workdaySummary(groups) };
}
