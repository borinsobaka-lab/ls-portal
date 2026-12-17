/**
 * Счётчики каркаса — один запрос на все значки рейки и меню (RPC
 * `portal_shell_counts`, db/migrations/2026-12-15_zz_shell_counts.sql).
 *
 * - Хуки счётчиков (`useChatUnread`, `useTaskCounters`, `useNotifUnread`,
 *   `useCalCounters`, `useOpenBugReports`, права и счётчики «Академии»)
 *   читают свои прежние ключи кэша, а их запрос — `loadShellPart`: все, кто
 *   спросил в одно мгновение, получают ответ одним запросом. Сброс ключа
 *   (`invalidateQueries`) и правка (`setQueryData`) работают как раньше.
 * - Realtime подключён — счётчики обновляют события (`refreshShellSoon` из
 *   lib/chats/realtime.ts), опрос — раз в 5 минут для страховки. Соединения
 *   нет — опрос с прежней частотой (`dueParts`). В скрытой вкладке опроса
 *   нет, при возврате — одно обновление (`useShellCountsTicker`).
 * - Сервер без функции (вкладка пережила откат) — прежние отдельные запросы.
 */
import { useEffect } from "react";
import { queryOptions, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";

import { supabase } from "@/integrations/supabase/client";
import type { AcadAccessInfo } from "@/lib/academy/types";
import { isRealtimeConnected, useRealtimeConnected } from "@/lib/chats/realtime-state";
import { unwrap } from "@/lib/query";
import type { TaskCounters } from "@/lib/tasks/types";
import {
  createPartGlue,
  createShellLoader,
  dueParts,
  isMissingFunction,
  LIVE_GUARD_MS,
  POLL_TICK_MS,
  SHELL_KEYS,
  SHELL_PARTS,
  ShellUnavailableError,
  type ShellPart,
} from "./batch";

export type ChatUnread = {
  chats: number;
  muted: number;
  /** Непрочитанных сообщений в чатах со звуком — число в названии вкладки. */
  messages?: number;
};

export type ShellValues = {
  notifications: number;
  chats: ChatUnread;
  tasks: TaskCounters;
  calendar: { invites: number };
  academy: AcadAccessInfo;
  bugs: number;
};

const loader = createShellLoader({
  fetchParts: async (parts) => {
    const { data, error } = await supabase.rpc("portal_shell_counts", { p_parts: parts });
    if (error) {
      if (isMissingFunction(error)) throw new ShellUnavailableError();
      throw new Error(error.message);
    }
    return (data ?? {}) as Partial<Record<ShellPart, unknown>>;
  },
  // Прежние отдельные запросы (имена функций — литералами: их видит check:db).
  fetchOne: {
    notifications: async () =>
      (await unwrap<number | null>(supabase.rpc("notif_unread_count"))) ?? 0,
    chats: async () =>
      (await unwrap<ChatUnread | null>(supabase.rpc("chat_unread_summary"))) ?? {
        chats: 0,
        muted: 0,
      },
    tasks: () => unwrap<TaskCounters>(supabase.rpc("task_counters")),
    calendar: () => unwrap<{ invites: number }>(supabase.rpc("cal_counters")),
    academy: () => unwrap<AcadAccessInfo>(supabase.rpc("acad_access")),
    bugs: async () =>
      (await unwrap<number | null>(supabase.rpc("portal_bug_reports_open_count"))) ?? 0,
  },
  // Сообщения об ошибках — только суперадминистратору: остальным база отдаёт null.
  whenNull: { bugs: 0 },
});

/** Часть счётчиков — общим запросом с соседями (или прежним отдельным). */
export const loadShellPart = <P extends ShellPart>(part: P) =>
  loader.load(part) as Promise<ShellValues[P]>;

/** Сколько ответ считается свежим: с Realtime его обновляют события. */
const shellStaleTime = (live: boolean) => (live ? LIVE_GUARD_MS : POLL_TICK_MS);

export function shellPartQuery<P extends ShellPart>(part: P) {
  return queryOptions({
    queryKey: SHELL_KEYS[part],
    queryFn: () => loadShellPart(part),
  });
}

/**
 * Счётчик из общего запроса. Свой таймер ему не нужен — опрос ведёт
 * `useShellCountsTicker`, события — `refreshShellSoon`.
 */
export function useShellPart<P extends ShellPart>(part: P, enabled = true) {
  const live = useRealtimeConnected();
  return useQuery({
    ...shellPartQuery(part),
    enabled,
    staleTime: shellStaleTime(live),
    refetchOnWindowFocus: false,
  });
}

/** Обновить счётчики сейчас: сброс их ключей, запрос — один на все части. */
export function refreshShell(qc: QueryClient, parts: readonly ShellPart[] = SHELL_PARTS) {
  for (const part of parts) {
    void qc.invalidateQueries({ queryKey: SHELL_KEYS[part], exact: true });
  }
}

const glues = new WeakMap<QueryClient, (parts: readonly ShellPart[]) => void>();

/** Обновить счётчики по событию: пачка событий за 400 мс — один запрос. */
export function refreshShellSoon(qc: QueryClient, parts: readonly ShellPart[]) {
  let glue = glues.get(qc);
  if (!glue) {
    glue = createPartGlue((batch) => refreshShell(qc, batch));
    glues.set(qc, glue);
  }
  glue(parts);
}

/**
 * Счётчики — вместе с правами каркаса (guard `_authenticated`): значки рейки
 * встают сразу, одним запросом со счётчиками «Академии».
 */
export function warmShellCounts(qc: QueryClient, fresh = false) {
  const staleTime = fresh ? 0 : shellStaleTime(isRealtimeConnected());
  for (const part of SHELL_PARTS) {
    // «Академия» — в запросах каркаса (acadAccessQuery, свой срок свежести).
    if (part !== "academy") void qc.prefetchQuery({ ...shellPartQuery(part), staleTime });
  }
}

/**
 * Страховочный опрос счётчиков (монтирует каркас один раз): с Realtime — раз
 * в 5 минут всё, без него — шаг 15 секунд, части с прежней частотой. В
 * скрытой вкладке не спрашиваем; вернулись — одно обновление.
 */
export function useShellCountsTicker(enabled: boolean) {
  const qc = useQueryClient();
  const live = useRealtimeConnected();
  useEffect(() => {
    if (!enabled) return;
    let tick = 0;
    const timer = window.setInterval(
      () => {
        if (document.visibilityState !== "visible") return;
        tick += 1;
        refreshShell(qc, live ? SHELL_PARTS : dueParts(tick));
      },
      live ? LIVE_GUARD_MS : POLL_TICK_MS,
    );
    const onVisible = () => {
      if (document.visibilityState === "visible") refreshShell(qc);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enabled, live, qc]);
}
