/**
 * Ссылки Яндекс Телемоста для событий календаря — фоновый цикл сервера портала
 * (db/migrations/2026-12-26_v_calendar_telemost.sql): раз в 10 секунд создать
 * ссылки, которых ещё нет (`cal_telemost_claim`), раз в час — продлить ключи,
 * которым пора. После «Создать» форма события не ждёт цикла —
 * `syncTelemostEvent`. Идёт в каждом контейнере с ключами Телемоста, как цикл
 * Zoom: строки берутся арендой.
 */
import { getSupabaseAdmin } from "@/integrations/supabase/client.server";

import {
  isTelemostRestricted,
  isTelemostRevoked,
  telemostAccessToken,
  telemostConfigured,
  telemostCreate,
  TelemostError,
} from "./telemost-api.server";

const TICK_MS = 10_000;
const KEYS_MS = 3_600_000;

const g = globalThis as typeof globalThis & {
  __calTelemostSync?: { started: boolean; busy: boolean; keysAt: number };
};
const state = (g.__calTelemostSync ??= { started: false, busy: false, keysAt: 0 });

export function startCalendarTelemostSync() {
  if (state.started || !telemostConfigured()) return;
  state.started = true;
  setInterval(() => void tick(), TICK_MS);
}

async function tick() {
  if (state.busy) return;
  state.busy = true;
  try {
    await createLinks(null);
    if (Date.now() - state.keysAt >= KEYS_MS) {
      state.keysAt = Date.now();
      await refreshKeys();
    }
  } catch (e) {
    console.error("[telemost]", e instanceof Error ? e.message : e);
  } finally {
    state.busy = false;
  }
}

/** Ссылка этого события — сейчас (сбой останется в карточке события). */
export async function syncTelemostEvent(eventId: string): Promise<void> {
  if (telemostConfigured()) await createLinks(eventId);
}

async function createLinks(eventId: string | null) {
  const db = getSupabaseAdmin();
  const { data, error } = await db.rpc("cal_telemost_claim", { p_limit: 10, p_event: eventId });
  if (error) {
    // Нет функции (миграция ещё не выполнена) — следующий проход.
    if (!error.message.includes("cal_telemost_claim"))
      console.error("[telemost] cal_telemost_claim:", error.message);
    return;
  }
  for (const j of (data as { event_id: string; user_id: string }[] | null) ?? []) {
    let done: Record<string, unknown>;
    try {
      const m = await telemostCreate(j.user_id);
      done = { p_meeting: m.id, p_url: m.url };
    } catch (e) {
      console.error("[telemost] встреча:", e instanceof Error ? e.message : e);
      done = {
        p_meeting: null,
        p_url: null,
        p_error: e instanceof TelemostError ? e.message : "Не удалось создать встречу в Телемосте.",
        p_retry_minutes: retryMinutes(e),
      };
    }
    const { error: saveError } = await db.rpc("cal_telemost_finish", {
      p_event: j.event_id,
      p_user: j.user_id,
      ...done,
    });
    if (saveError) console.error("[telemost] cal_telemost_finish:", saveError.message);
  }
}

const retryMinutes = (e: unknown) =>
  isTelemostRevoked(e) ||
  isTelemostRestricted(e) ||
  (e instanceof TelemostError && e.status === 429)
    ? 60
    : 5;

/** Продлить ключи и тех, кто давно не создавал встреч: иначе они истекут. */
async function refreshKeys() {
  const { data, error } = await getSupabaseAdmin()
    .from("cal_telemost_accounts")
    .select("user_id")
    .eq("status", "ok")
    .lte("refresh_at", new Date().toISOString())
    .limit(100);
  if (error) return;
  for (const { user_id } of (data as { user_id: string }[] | null) ?? []) {
    await telemostAccessToken(user_id).catch((e) =>
      console.error("[telemost] продлить ключ:", e instanceof Error ? e.message : e),
    );
  }
}
