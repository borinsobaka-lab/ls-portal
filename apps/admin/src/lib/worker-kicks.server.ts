/**
 * Сайт и фоновые задачи в разных контейнерах (DEPLOY.md, шаг 19).
 *
 * Контейнер сайта запускается с `PUSH_WORKER=off` и фоновых циклов не ведёт
 * (рассылки, сборщики «Аналитики», обработка 1С не отнимают процессор у
 * страниц, выкладка сайта их не обрывает). Когда сайту нужно «сделай
 * сейчас» («Отправить» у пуша, «1. Обработать», заявка квиза), он кладёт
 * просьбу в базу (`portal_worker_kick`), а контейнер фоновых задач забирает
 * её раз в несколько секунд (`portal_worker_kicks_take`) и выполняет.
 *
 * Один контейнер на всё (переменная не задана) — как раньше: просьбы
 * выполняются на месте, в базу ничего не пишется.
 */
import { getSupabaseAdmin, hasSupabaseAdmin } from "@/integrations/supabase/client.server";

const TICK_MS = 3_000;

const g = globalThis as typeof globalThis & { __lsWorkerKicks?: { started: boolean } };
const state = (g.__lsWorkerKicks ??= { started: false });

/** Ведёт ли этот сервер фоновые задачи (`PUSH_WORKER=off` — нет, только сайт). */
export function runsBackgroundWork(): boolean {
  return process.env.PUSH_WORKER !== "off";
}

/** Сайт без фоновых задач просит контейнер фоновых задач выполнить `key` сейчас. */
export async function requestWorkerKick(key: string): Promise<void> {
  if (runsBackgroundWork() || !hasSupabaseAdmin()) return;
  const { error } = await getSupabaseAdmin().rpc("portal_worker_kick", { p_key: key });
  if (error) console.error("[worker] просьба", key, error.message);
}

/** Контейнер фоновых задач: забирать просьбы сайта и выполнять. */
export function startWorkerKicks(handle: (key: string) => void) {
  if (state.started || !runsBackgroundWork() || !hasSupabaseAdmin()) return;
  state.started = true;
  let busy = false;
  setInterval(() => {
    if (busy) return;
    busy = true;
    void take(handle).finally(() => {
      busy = false;
    });
  }, TICK_MS);
}

async function take(handle: (key: string) => void) {
  const { data, error } = await getSupabaseAdmin().rpc("portal_worker_kicks_take");
  // Нет функции (миграция ещё не выполнена) или сбой сети — следующий проход.
  if (error || !Array.isArray(data)) return;
  for (const key of data) {
    if (typeof key !== "string") continue;
    try {
      handle(key);
    } catch (e) {
      console.error("[worker] просьба", key, (e as Error).message);
    }
  }
}
