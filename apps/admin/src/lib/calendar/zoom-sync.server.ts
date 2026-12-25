/**
 * Встречи Zoom событий календаря — фоновый цикл сервера портала
 * (db/migrations/2026-12-26_s_calendar_zoom.sql): раз в 10 секунд создать или
 * обновить встречи событий, которые поменялись (`cal_zoom_claim`), и удалить в
 * Zoom ненужные (`cal_zoom_purge_claim`: событие удалено, звонок выключен).
 * После «Создать» форма события не ждёт цикла — `syncZoomEvent`.
 *
 * Идёт в каждом контейнере с ключами Zoom, и при `PUSH_WORKER=off` тоже, как
 * синхронизация Google: строки берутся арендой, двойной работы нет.
 */
import { getSupabaseAdmin } from "@/integrations/supabase/client.server";

import { zoomMeetingBody, type ZoomJob } from "./zoom";
import {
  isZoomRevoked,
  zoomConfigured,
  zoomDeleteMeeting,
  ZoomError,
  zoomSaveMeeting,
} from "./zoom-api.server";

const TICK_MS = 10_000;

const g = globalThis as typeof globalThis & {
  __calZoomSync?: { started: boolean; busy: boolean };
};
const state = (g.__calZoomSync ??= { started: false, busy: false });

export function startCalendarZoomSync() {
  if (state.started || !zoomConfigured()) return;
  state.started = true;
  setInterval(() => void tick(), TICK_MS);
}

async function tick() {
  if (state.busy) return;
  state.busy = true;
  try {
    await purge(null);
    await syncEvents(null);
  } catch (e) {
    console.error("[zoom]", e instanceof Error ? e.message : e);
  } finally {
    state.busy = false;
  }
}

/** Встреча этого события — сейчас (сбой останется в карточке события). */
export async function syncZoomEvent(eventId: string): Promise<void> {
  if (zoomConfigured()) await syncEvents(eventId);
}

/** Удалить в Zoom то, что ждёт удаления у человека (перед отключением). */
export const purgeZoomOf = (userId: string) => purge(userId);

async function claim<T>(fn: string, args: Record<string, unknown>): Promise<T[]> {
  const { data, error } = await getSupabaseAdmin().rpc(fn, args);
  // Нет функции (миграция ещё не выполнена) — следующий проход.
  if (error) {
    if (!error.message.includes(fn)) console.error(`[zoom] ${fn}:`, error.message);
    return [];
  }
  return (data as T[] | null) ?? [];
}

async function syncEvents(eventId: string | null) {
  const jobs = await claim<ZoomJob>("cal_zoom_claim", { p_limit: 10, p_event: eventId });
  for (const j of jobs) {
    let done: Record<string, unknown>;
    try {
      const m = await zoomSaveMeeting(j.user_id, j.meeting_id, zoomMeetingBody(j));
      done = m
        ? { p_meeting: m.id, p_url: m.url }
        : { p_meeting: j.meeting_id, p_url: await currentUrl(j.event_id) };
    } catch (e) {
      console.error("[zoom] встреча:", e instanceof Error ? e.message : e);
      done = {
        p_meeting: null,
        p_url: null,
        p_error: e instanceof ZoomError ? e.message : "Не удалось создать встречу в Zoom.",
        p_retry_minutes: retryMinutes(e),
      };
    }
    const { error } = await getSupabaseAdmin().rpc("cal_zoom_finish", {
      p_event: j.event_id,
      p_user: j.user_id,
      p_dirty: j.dirty_at,
      ...done,
    });
    if (error) console.error("[zoom] cal_zoom_finish:", error.message);
  }
}

async function currentUrl(eventId: string): Promise<string | null> {
  const { data } = await getSupabaseAdmin()
    .from("cal_zoom_meetings")
    .select("join_url")
    .eq("event_id", eventId)
    .maybeSingle();
  return (data as { join_url: string | null } | null)?.join_url ?? null;
}

const retryMinutes = (e: unknown) =>
  isZoomRevoked(e) || (e instanceof ZoomError && e.status === 429) ? 60 : 5;

async function purge(userId: string | null) {
  const jobs = await claim<{ id: number; user_id: string; meeting_id: string }>(
    "cal_zoom_purge_claim",
    { p_limit: 20, p_user: userId },
  );
  for (const j of jobs) {
    let ok = true;
    try {
      await zoomDeleteMeeting(j.user_id, j.meeting_id);
    } catch (e) {
      ok = false;
      console.error("[zoom] удалить встречу:", e instanceof Error ? e.message : e);
    }
    await getSupabaseAdmin().rpc("cal_zoom_purge_finish", { p_id: j.id, p_ok: ok });
  }
}
