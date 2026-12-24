/**
 * Уборка MCP (MCP.md) — фоновый цикл сервера портала, сервис-ключ: раз в
 * сутки `mcp_housekeeping` удаляет просроченные коды и токены, журнал вызовов
 * старше 90 дней и давно отключённые подключения. Проверка — раз в час
 * (сервер мог перезапуститься), ошибка — в лог, следующий проход повторит.
 * `PUSH_WORKER=off` — уборку ведёт другой сервер.
 */
import { getSupabaseAdmin, hasSupabaseAdmin } from "@/integrations/supabase/client.server";
import { runsBackgroundWork } from "@/lib/worker-kicks.server";

const TICK_MS = 60 * 60 * 1000;

const g = globalThis as typeof globalThis & {
  __mcpHousekeeping?: { started: boolean; running: boolean; dailyDone: string };
};
const state = (g.__mcpHousekeeping ??= { started: false, running: false, dailyDone: "" });

export function startMcpHousekeeping() {
  if (state.started || !hasSupabaseAdmin() || !runsBackgroundWork()) return;
  state.started = true;
  setTimeout(() => void runMcpHousekeeping(), 150_000);
  setInterval(() => void runMcpHousekeeping(), TICK_MS);
}

async function runMcpHousekeeping(now = new Date()): Promise<void> {
  const day = now.toISOString().slice(0, 10);
  if (state.running || state.dailyDone === day) return;
  state.running = true;
  try {
    const { data, error } = await getSupabaseAdmin().rpc("mcp_housekeeping");
    if (error) throw new Error(error.message);
    state.dailyDone = day;
    if (data) console.log(`[mcp] удалено записей журнала старше 90 дней: ${data}`);
  } catch (e) {
    console.error("[mcp] уборка:", e instanceof Error ? e.message : e);
  } finally {
    state.running = false;
  }
}
