/**
 * Календарь — запросы и кэш (RPC `cal_*`,
 * db/migrations/2026-11-08_zzzzzzzzzzz_calendar.sql). Ключи ["cal", …]: после
 * записи — invalidateCalendar; событие Realtime «calendar» в личной теме
 * (lib/chats/realtime.ts) делает то же, без соединения — опрос.
 *
 * Какие календари и слои показаны — у каждого человека в браузере
 * (localStorage: это удобство, не данные).
 */
import { keepPreviousData, queryOptions, useQuery, type QueryClient } from "@tanstack/react-query";
import { useCallback, useSyncExternalStore } from "react";

import { supabase } from "@/integrations/supabase/client";
import { useRealtimeConnected } from "@/lib/chats/realtime-state";
import { unwrap } from "@/lib/query";
import { LIVE_GUARD_MS } from "@/lib/shell/batch";
import { useShellPart } from "@/lib/shell/counts";
import type { GoogleAccount, GoogleOccurrence } from "./google";
import { getTelemostConfig } from "./telemost.functions";
import { getZoomConfig } from "./zoom.functions";
import type {
  CallAccount,
  CalEvent,
  CalInvite,
  CalLayer,
  CalOccurrence,
  CalOverlays,
  CalSourceOptions,
  Calendar,
  CalendarFull,
  Response,
} from "./types";

async function calRpc<T = unknown>(fn: string, args?: Record<string, unknown>): Promise<T> {
  return (await unwrap<T>(supabase.rpc(fn, args))) as T;
}

const invalidateCalendar = (qc: QueryClient) => qc.invalidateQueries({ queryKey: ["cal"] });

// ---- Чтение ----------------------------------------------------------------------------

export const calendarsQuery = queryOptions({
  queryKey: ["cal", "calendars"],
  queryFn: async () => (await calRpc<Calendar[] | null>("cal_calendars_list")) ?? [],
  staleTime: 60_000,
  meta: { errorMessage: "Не удалось загрузить календари" },
});

/** `ready` — список календарей уже известен (без него запрос ушёл бы с пустым набором). */
export function useCalendarEvents(
  from: string | null,
  to: string | null,
  calendars: string[],
  ready = true,
) {
  const live = useRealtimeConnected();
  const ids = [...calendars].sort();
  return useQuery({
    queryKey: ["cal", "range", from, to, ids.join(",")],
    queryFn: async () =>
      (await calRpc<CalOccurrence[] | null>("cal_events_range", {
        p_from: from,
        p_to: to,
        p_calendars: ids,
      })) ?? [],
    enabled: ready && !!from && !!to,
    placeholderData: keepPreviousData,
    // С Realtime сетку обновляют события календаря; опрос — редкая страховка.
    refetchInterval: live ? LIVE_GUARD_MS : 30_000,
    refetchOnWindowFocus: !live,
    meta: { errorMessage: "Не удалось загрузить события" },
  });
}

const OVERLAYS_KEY = ["cal", "overlays"] as const;

export function useCalendarOverlays(from: string | null, to: string | null, enabled: boolean) {
  return useQuery({
    queryKey: [...OVERLAYS_KEY, from, to],
    queryFn: () => calRpc<CalOverlays>("cal_overlays", { p_from: from, p_to: to }),
    enabled: enabled && !!from && !!to,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });
}

/**
 * Срок задачи — на сетку сразу, до ответа базы (перетащили из списка задач).
 * Сбой — вызывающий перезапрашивает слои (`refreshOverlays`).
 */
export async function putTaskOnGrid(qc: QueryClient, task: CalOverlays["tasks"][number]) {
  await qc.cancelQueries({ queryKey: OVERLAYS_KEY });
  for (const [key, data] of qc.getQueriesData<CalOverlays>({ queryKey: OVERLAYS_KEY })) {
    if (!data) continue;
    const [, , from, to] = key as [string, string, string, string];
    const at = Date.parse(task.deadline);
    const tasks = data.tasks.filter((t) => Number(t.number) !== task.number);
    if (at >= Date.parse(from) && at < Date.parse(to)) tasks.push(task);
    qc.setQueryData<CalOverlays>(key, { ...data, tasks });
  }
}

export const refreshOverlays = (qc: QueryClient) =>
  qc.invalidateQueries({ queryKey: OVERLAYS_KEY });

export const calEventQuery = (id: string, occ: string | null) =>
  queryOptions({
    queryKey: ["cal", "event", id, occ],
    queryFn: () => calRpc<CalEvent>("cal_event_get", { p_id: id, p_occ: occ }),
    retry: false,
  });

/** «Ждут ответа» — часть общего запроса счётчиков каркаса (lib/shell/counts.ts). */
export function useCalCounters(enabled = true) {
  return useShellPart("calendar", enabled).data ?? { invites: 0 };
}

export const calInvitesQuery = queryOptions({
  queryKey: ["cal", "invites"],
  queryFn: async () => (await calRpc<CalInvite[] | null>("cal_invites")) ?? [],
});

export const calendarQuery = (id: string) =>
  queryOptions({
    queryKey: ["cal", "calendar", id],
    queryFn: () => calRpc<CalendarFull>("cal_calendar_get", { p_id: id }),
  });

export const calSourceOptionsQuery = queryOptions({
  queryKey: ["cal", "source-options"],
  queryFn: () => calRpc<CalSourceOptions>("cal_source_options"),
  staleTime: 5 * 60_000,
});

// ---- Google Календарь (lib/calendar/google.ts) ---------------------------------------

/** Подключение Google человека (null — не подключён). */
export const googleAccountQuery = queryOptions({
  queryKey: ["cal", "google", "account"],
  queryFn: () => calRpc<GoogleAccount | null>("cal_google_get"),
  staleTime: 30_000,
});

/** Настроен ли Zoom на сервере портала. */
export const zoomConfigQuery = queryOptions({
  queryKey: ["cal", "zoom", "config"],
  queryFn: () => getZoomConfig(),
  staleTime: 5 * 60_000,
});

/** Подключение Zoom человека (null — не подключён). */
export const zoomAccountQuery = queryOptions({
  queryKey: ["cal", "zoom", "account"],
  queryFn: () => calRpc<CallAccount | null>("cal_zoom_get"),
  staleTime: 30_000,
});

/** Настроен ли Яндекс Телемост на сервере портала. */
export const telemostConfigQuery = queryOptions({
  queryKey: ["cal", "telemost", "config"],
  queryFn: () => getTelemostConfig(),
  staleTime: 5 * 60_000,
});

/** Подключение Телемоста человека (null — не подключён). */
export const telemostAccountQuery = queryOptions({
  queryKey: ["cal", "telemost", "account"],
  queryFn: () => calRpc<CallAccount | null>("cal_telemost_get"),
  staleTime: 30_000,
});

/** События Google на сетке — только при подключённой загрузке. */
export function useGoogleEvents(from: string | null, to: string | null, enabled: boolean) {
  return useQuery({
    queryKey: ["cal", "google", "range", from, to],
    queryFn: async () =>
      (await calRpc<GoogleOccurrence[] | null>("cal_google_range", { p_from: from, p_to: to })) ??
      [],
    enabled: enabled && !!from && !!to,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });
}

export async function saveGoogleSettings(qc: QueryClient, p: Record<string, unknown>) {
  await calRpc("cal_google_settings_save", { p });
  void qc.invalidateQueries({ queryKey: ["cal", "google"] });
}

// ---- Запись ----------------------------------------------------------------------------

export async function saveEvent(qc: QueryClient, id: string | null, p: Record<string, unknown>) {
  const r = await calRpc<string>("cal_event_save", { p_id: id, p });
  void invalidateCalendar(qc);
  return r;
}

export async function saveOccurrence(
  qc: QueryClient,
  id: string,
  occ: string,
  p: Record<string, unknown>,
) {
  const r = await calRpc<string>("cal_event_occurrence_save", { p_id: id, p_occ: occ, p });
  void invalidateCalendar(qc);
  return r;
}

export async function deleteEvent(qc: QueryClient, id: string, occ: string | null) {
  await calRpc("cal_event_delete", { p_id: id, p_occ: occ });
  void invalidateCalendar(qc);
}

export async function respondEvent(
  qc: QueryClient,
  id: string,
  response: Exclude<Response, "pending">,
) {
  await calRpc("cal_event_respond", { p_id: id, p_response: response });
  void invalidateCalendar(qc);
}

export async function saveMyReminders(qc: QueryClient, id: string, minutes: number[] | null) {
  await calRpc("cal_event_my_reminders", { p_id: id, p_minutes: minutes });
  void invalidateCalendar(qc);
}

export async function saveCalendar(qc: QueryClient, id: string | null, p: Record<string, unknown>) {
  const r = await calRpc<string>("cal_calendar_save", { p_id: id, p });
  void invalidateCalendar(qc);
  return r;
}

export async function deleteCalendar(qc: QueryClient, id: string) {
  await calRpc("cal_calendar_delete", { p_id: id });
  void invalidateCalendar(qc);
}

// ---- Что показано (в браузере человека) ------------------------------------------------

type Prefs = { hidden: string[]; layers: Record<CalLayer, boolean> };
const PREFS_KEY = "calendar_prefs";
const DEFAULT_PREFS: Prefs = {
  hidden: [],
  layers: { tasks: true, birthdays: true, absences: true },
};

let prefs: Prefs | null = null;
const listeners = new Set<() => void>();

function readPrefs(): Prefs {
  if (prefs) return prefs;
  if (typeof window === "undefined") return DEFAULT_PREFS;
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    const p = raw ? (JSON.parse(raw) as Partial<Prefs>) : {};
    prefs = {
      hidden: Array.isArray(p.hidden) ? p.hidden.filter((x) => typeof x === "string") : [],
      layers: { ...DEFAULT_PREFS.layers, ...(p.layers ?? {}) },
    };
  } catch {
    prefs = DEFAULT_PREFS;
  }
  return prefs;
}

function writePrefs(next: Prefs) {
  prefs = next;
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(next));
  } catch {
    // приватный режим — настройка живёт до перезагрузки
  }
  listeners.forEach((l) => l());
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function useCalendarPrefs() {
  const p = useSyncExternalStore(subscribe, readPrefs, () => DEFAULT_PREFS);
  const toggleCalendar = useCallback((id: string) => {
    const cur = readPrefs();
    writePrefs({
      ...cur,
      hidden: cur.hidden.includes(id) ? cur.hidden.filter((x) => x !== id) : [...cur.hidden, id],
    });
  }, []);
  const showCalendar = useCallback((id: string) => {
    const cur = readPrefs();
    if (cur.hidden.includes(id)) writePrefs({ ...cur, hidden: cur.hidden.filter((x) => x !== id) });
  }, []);
  const toggleLayer = useCallback((layer: CalLayer) => {
    const cur = readPrefs();
    writePrefs({ ...cur, layers: { ...cur.layers, [layer]: !cur.layers[layer] } });
  }, []);
  const showLayer = useCallback((layer: CalLayer) => {
    const cur = readPrefs();
    if (!cur.layers[layer]) writePrefs({ ...cur, layers: { ...cur.layers, [layer]: true } });
  }, []);
  return { ...p, toggleCalendar, showCalendar, toggleLayer, showLayer };
}
