/**
 * Повтор запроса к базе, пока PostgREST перечитывает схему.
 *
 * После каждой миграции (выкладка портала) PostgREST заново читает схему
 * базы; функций в ней тысячи, и несколько секунд — до минуты — он отвечает
 * на всё 503 с кодом PGRST002 «Could not query the database for the schema
 * cache. Retrying.». Такой запрос база не выполняла, поэтому повторить его
 * безопасно и для записи. Повторяем только PGRST002 и только запросы
 * `/rest/v1/`, с паузами 0,5 → 1 → 2 → 4 → 4… с (всего до ~40 с).
 */
const DELAYS_MS = [500, 1000, 2000, 4000, 4000, 4000, 4000, 4000, 4000, 4000, 4000, 4000];

function urlOf(input: RequestInfo | URL): string {
  return typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
}

async function isSchemaCacheMiss(response: Response): Promise<boolean> {
  if (response.status !== 503) return false;
  try {
    const body = (await response.clone().json()) as { code?: unknown };
    return body?.code === "PGRST002";
  } catch {
    return false;
  }
}

function wait(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Обёртка над `fetch` (своим, если задан) с повтором при PGRST002. */
export function withSchemaRetry(
  base: typeof fetch = (input, init) => fetch(input, init),
  delays: readonly number[] = DELAYS_MS,
): typeof fetch {
  return async (input, init) => {
    // Тело Request читается один раз — такой запрос не повторить.
    if (!urlOf(input).includes("/rest/v1/") || input instanceof Request) {
      return base(input, init);
    }
    let response = await base(input, init);
    for (const ms of delays) {
      if (!(await isSchemaCacheMiss(response))) return response;
      await wait(ms, init?.signal);
      response = await base(input, init);
    }
    return response;
  };
}
