/**
 * Чистка замеров «Скорости и ошибок» — фоновый цикл сервера портала
 * (сервис-ключ; db/migrations/2026-12-15_z_portal_telemetry.sql): раз в сутки
 * `portal_telemetry_housekeeping` удаляет замеры старше 30 дней. Проверка —
 * раз в час (сервер мог перезапуститься), ошибка — в лог, следующий проход
 * повторит. `PUSH_WORKER=off` — чистку ведёт другой сервер.
 */
import { getSupabaseAdmin, hasSupabaseAdmin } from "@/integrations/supabase/client.server";
import { runsBackgroundWork } from "@/lib/worker-kicks.server";

const TICK_MS = 60 * 60 * 1000;

const g = globalThis as typeof globalThis & {
  __telemetryHousekeeping?: { started: boolean; running: boolean; dailyDone: string };
};
const state = (g.__telemetryHousekeeping ??= { started: false, running: false, dailyDone: "" });

export function startTelemetryHousekeeping() {
  if (state.started || !hasSupabaseAdmin() || !runsBackgroundWork()) return;
  state.started = true;
  setTimeout(() => void runTelemetryHousekeeping(), 120_000);
  setInterval(() => void runTelemetryHousekeeping(), TICK_MS);
}

export async function runTelemetryHousekeeping(now = new Date()): Promise<void> {
  const day = now.toISOString().slice(0, 10);
  if (state.running || state.dailyDone === day) return;
  state.running = true;
  try {
    const { data, error } = await getSupabaseAdmin().rpc("portal_telemetry_housekeeping");
    if (error) throw new Error(error.message);
    state.dailyDone = day;
    if (data) console.log(`[telemetry] удалено замеров старше 30 дней: ${data}`);
  } catch (e) {
    console.error("[telemetry] чистка:", e instanceof Error ? e.message : e);
  } finally {
    state.running = false;
  }
}
