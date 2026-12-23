/**
 * Уведомления портала — запросы (схема —
 * db/migrations/2026-11-07_zz_portal_notifications.sql): лента, счётчик
 * непрочитанных, личные настройки, устройства для пушей.
 */
import {
  queryOptions,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
  type InfiniteData,
} from "@tanstack/react-query";
import { useCallback } from "react";

import { supabase } from "@/integrations/supabase/client";
import { unwrap } from "@/lib/query";
import { shellPartQuery, useShellPart } from "@/lib/shell/counts";
import { notifKindsParam } from "./filter";
import type { NotifPrefs } from "./kinds";

export type NotifItem = {
  id: string;
  kind: string;
  title: string;
  body: string | null;
  url: string | null;
  actor_id: string | null;
  actor_name: string | null;
  actor_avatar: string | null;
  count: number;
  created_at: string;
  updated_at: string;
  read_at: string | null;
};

export type PortalSettings = {
  timezone: string;
  /** Пояс — по устройству; false — человек выбрал его сам. */
  timezone_auto?: boolean;
  workday_end: string;
  prefs: NotifPrefs;
  dnd_until: string | null;
  quiet_enabled: boolean;
  quiet_from: string;
  quiet_to: string;
  quiet_weekends: boolean;
  /** Куда уходят письма-уведомления (null — у человека нет почты). */
  email: string | null;
};

export type PushDeviceRow = {
  id: string;
  user_agent: string | null;
  created_at: string;
  last_sent_at: string | null;
};

const KEY = "notif_items";

/**
 * Счётчик «Уведомлений» в рейке — часть общего запроса счётчиков каркаса
 * (lib/shell/counts.ts): по событию Realtime, при возврате во вкладку и
 * страховочным опросом. Ключ прежний — ["notif_items", "unread"].
 */
const notifUnreadQuery = shellPartQuery("notifications");

export function useNotifUnread(): number {
  return useShellPart("notifications").data ?? 0;
}

const PAGE = 30;

/**
 * Лента: `kind` — фильтр по видам (lib/notifications/filter.ts: раздел
 * `task` или вид `task.overdue`; пусто — все).
 */
export function useNotifFeed(unreadOnly: boolean, kind = "", enabled = true) {
  return useInfiniteQuery({
    queryKey: [KEY, "feed", unreadOnly, kind],
    queryFn: async ({ pageParam }) =>
      (await unwrap<NotifItem[] | null>(
        supabase.rpc("notif_list", {
          p_before: pageParam,
          p_limit: PAGE,
          p_unread_only: unreadOnly,
          p_kinds: notifKindsParam(kind),
        }),
      )) ?? [],
    initialPageParam: null as string | null,
    getNextPageParam: (last) => (last.length < PAGE ? undefined : last[last.length - 1].updated_at),
    enabled,
    refetchOnWindowFocus: true,
    meta: { errorMessage: "Не удалось загрузить уведомления" },
  });
}

/** Отметить прочитанным: выбранные или все (ids не передан). */
export function useMarkNotifRead() {
  const queryClient = useQueryClient();
  return useCallback(
    async (ids?: string[]) => {
      if (ids && ids.length === 0) return;
      await unwrap(supabase.rpc("notif_mark_read", { p_ids: ids ?? null }));
      // Раньше сбрасывался весь кэш уведомлений, и лента перезапрашивала каждую
      // загруженную страницу ради одной отметки. Теперь отметка ставится в
      // кэше ленты на месте, а с сервера перечитывается только счётчик.
      const marked = ids ? new Set(ids) : null;
      const readAt = new Date().toISOString();
      let changed = 0;
      // Все ленты «Все» (с любым фильтром видов): одно уведомление может быть
      // в нескольких — считаем его один раз.
      const counted = new Set<string>();
      queryClient.setQueriesData<InfiniteData<NotifItem[], string | null>>(
        { queryKey: [KEY, "feed", false] },
        (feed) =>
          feed && {
            ...feed,
            pages: feed.pages.map((page) =>
              page.map((item) => {
                if (item.read_at || (marked && !marked.has(item.id))) return item;
                if (!counted.has(item.id)) {
                  counted.add(item.id);
                  changed += 1;
                }
                return { ...item, read_at: readAt };
              }),
            ),
          },
      );
      queryClient.setQueryData<number>(notifUnreadQuery.queryKey, (count) =>
        count === undefined ? count : marked ? Math.max(0, count - changed) : 0,
      );
      await Promise.all([
        // Точное число — с сервера (отмеченного могло не быть в загруженной ленте).
        queryClient.invalidateQueries({ queryKey: notifUnreadQuery.queryKey, exact: true }),
        // «Непрочитанные»: прочитанное из списка уходит — он короткий и
        // перечитывается, только если открыт.
        queryClient.invalidateQueries({ queryKey: [KEY, "feed", true] }),
      ]);
    },
    [queryClient],
  );
}

export const portalSettingsQuery = queryOptions({
  queryKey: ["portal_user_settings"],
  queryFn: async () => (await unwrap<PortalSettings>(supabase.rpc("portal_settings_get")))!,
  staleTime: 5 * 60_000,
  meta: { errorMessage: "Не удалось загрузить настройки" },
});

export function usePortalSettings() {
  return useQuery(portalSettingsQuery);
}

export function useSavePortalSettings() {
  const queryClient = useQueryClient();
  return useCallback(
    async (patch: Partial<PortalSettings>) => {
      const next = await unwrap<PortalSettings>(supabase.rpc("portal_settings_save", { p: patch }));
      queryClient.setQueryData(portalSettingsQuery.queryKey, next ?? undefined);
      return next;
    },
    [queryClient],
  );
}

export const pushDevicesQuery = queryOptions({
  queryKey: ["portal_push_devices"],
  queryFn: async () =>
    (await unwrap<PushDeviceRow[] | null>(supabase.rpc("portal_push_devices"))) ?? [],
  meta: { errorMessage: "Не удалось загрузить устройства" },
});

/** Сейчас действует «Не беспокоить» (разово). */
export function dndActive(settings: PortalSettings | undefined, now = Date.now()): boolean {
  return !!settings?.dnd_until && new Date(settings.dnd_until).getTime() > now;
}
