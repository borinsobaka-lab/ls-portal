/**
 * Счётчики каркаса (значки рейки и меню) — логика без React и без сети.
 *
 * Раньше каждый счётчик шёл своим запросом и по своему таймеру. Теперь все,
 * кому в одно мгновение понадобились счётчики, получают их одним запросом
 * `portal_shell_counts` (db/migrations/2026-12-15_zz_shell_counts.sql):
 * просьбы склеиваются за пару десятков миллисекунд. Ключи кэша у счётчиков
 * прежние — места, где их сбрасывают и правят, работают как раньше.
 */

export const SHELL_PARTS = [
  "notifications",
  "chats",
  "tasks",
  "calendar",
  "academy",
  "bugs",
  "club",
] as const;

export type ShellPart = (typeof SHELL_PARTS)[number];

/** Ключи кэша счётчиков — те же, что были у отдельных запросов. */
export const SHELL_KEYS = {
  notifications: ["notif_items", "unread"],
  chats: ["chat_unread"],
  tasks: ["tasks", "counters"],
  calendar: ["cal", "counters"],
  academy: ["acad", "access"],
  bugs: ["portal_bug_reports", "open-count"],
  club: ["club", "counts"],
} as const satisfies Record<ShellPart, readonly string[]>;

export const isShellPart = (value: unknown): value is ShellPart =>
  typeof value === "string" && (SHELL_PARTS as readonly string[]).includes(value);

// ---- Как часто --------------------------------------------------------------------

/** Realtime подключён: счётчики приходят по событиям, опрос — редкая страховка. */
export const LIVE_GUARD_MS = 5 * 60_000;
/** Realtime нет: шаг опроса. Части спрашиваются с прежней частотой — `dueParts`. */
export const POLL_TICK_MS = 15_000;
/** Пачка событий Realtime — один запрос счётчиков. */
const EVENT_GLUE_MS = 400;

/** Раз в сколько шагов опроса спрашивать часть (без Realtime — как было до общего запроса). */
const POLL_EVERY: Record<ShellPart, number> = {
  chats: 1, // 15 с
  notifications: 2, // 30 с
  tasks: 2, // 30 с
  calendar: 4, // 60 с
  bugs: 4, // 60 с
  club: 4, // 60 с
  academy: 8, // 2 мин
};

/** Какие части пора спросить на шаге опроса `tick` (1, 2, 3…). */
export function dueParts(tick: number): ShellPart[] {
  return SHELL_PARTS.filter((part) => tick % POLL_EVERY[part] === 0);
}

/**
 * Какие счётчики могло поменять уведомление: свой (если оно в ленте) и
 * счётчик раздела — «просрочена» приходит только уведомлением, события
 * задачи при этом нет.
 */
export function partsForNotif(kind: string, feed: boolean): ShellPart[] {
  const parts: ShellPart[] = feed ? ["notifications"] : [];
  if (kind.startsWith("task.")) parts.push("tasks");
  else if (kind.startsWith("cal.")) parts.push("calendar");
  else if (kind.startsWith("chat.")) parts.push("chats");
  return parts;
}

// ---- Старый сервер ------------------------------------------------------------------

type RpcError = { code?: string | null; message?: string | null };

/**
 * Функции на сервере ещё нет: вкладка с новым кодом пережила откат или
 * открыта против базы без миграции. PostgREST отвечает PGRST202 (нет в
 * кэше схемы), Postgres — 42883.
 */
export function isMissingFunction(error: RpcError | null | undefined): boolean {
  if (!error) return false;
  if (error.code === "PGRST202" || error.code === "42883") return true;
  return /could not find the function|function .* does not exist/i.test(error.message ?? "");
}

export class ShellUnavailableError extends Error {
  constructor() {
    super("portal_shell_counts недоступна");
    this.name = "ShellUnavailableError";
  }
}

// ---- Склейка просьб -------------------------------------------------------------------

export type ShellLoaderDeps = {
  /** Общий запрос: части → ответ. Нет функции на сервере — ShellUnavailableError. */
  fetchParts: (parts: ShellPart[]) => Promise<Partial<Record<ShellPart, unknown>>>;
  /** Прежние отдельные запросы — откат для старого сервера и несчитавшейся части. */
  fetchOne: Record<ShellPart, () => Promise<unknown>>;
  /** Что вернуть, когда сервер ответил null «нет права» (без отката на отдельный запрос). */
  whenNull: Partial<Record<ShellPart, unknown>>;
  /** Сколько ждать соседних просьб. */
  delayMs?: number;
  /** Сколько не пробовать общий запрос после «функции нет». */
  retryMs?: number;
  now?: () => number;
  schedule?: (run: () => void, ms: number) => void;
};

type Waiter = { resolve: (value: unknown) => void; reject: (error: unknown) => void };

/**
 * Загрузчик частей: `load(part)` из разных мест в одно мгновение — один
 * общий запрос. Сервер без функции — прежние отдельные запросы (и повторная
 * попытка общего через `retryMs`). Часть пришла null — её отдельный запрос
 * (он покажет настоящую ошибку); для частей из `whenNull` null — это ответ.
 */
export function createShellLoader(deps: ShellLoaderDeps) {
  const delayMs = deps.delayMs ?? 20;
  const retryMs = deps.retryMs ?? 5 * 60_000;
  const now = deps.now ?? Date.now;
  const schedule = deps.schedule ?? ((run, ms) => void setTimeout(run, ms));
  let pending = new Map<ShellPart, Waiter[]>();
  let legacyUntil = 0;

  const settle = (waiters: Waiter[], work: Promise<unknown>) => {
    work.then(
      (value) => waiters.forEach((w) => w.resolve(value)),
      (error) => waiters.forEach((w) => w.reject(error)),
    );
  };

  async function flush() {
    const batch = pending;
    pending = new Map();
    const parts = [...batch.keys()];
    if (parts.length === 0) return;
    try {
      const answer = await deps.fetchParts(parts);
      for (const [part, waiters] of batch) {
        const value = answer[part];
        if (value !== null && value !== undefined) waiters.forEach((w) => w.resolve(value));
        else if (part in deps.whenNull) waiters.forEach((w) => w.resolve(deps.whenNull[part]));
        else settle(waiters, deps.fetchOne[part]());
      }
    } catch (error) {
      if (error instanceof ShellUnavailableError) {
        legacyUntil = now() + retryMs;
        for (const [part, waiters] of batch) settle(waiters, deps.fetchOne[part]());
      } else {
        for (const waiters of batch.values()) waiters.forEach((w) => w.reject(error));
      }
    }
  }

  return {
    load(part: ShellPart): Promise<unknown> {
      if (now() < legacyUntil) return deps.fetchOne[part]();
      return new Promise((resolve, reject) => {
        const waiters = pending.get(part);
        if (waiters) {
          waiters.push({ resolve, reject });
          return;
        }
        const first = pending.size === 0;
        pending.set(part, [{ resolve, reject }]);
        if (first) schedule(() => void flush(), delayMs);
      });
    },
    /** Работает ли сейчас откат на отдельные запросы. */
    isLegacy: () => now() < legacyUntil,
  };
}

// ---- Склейка событий -------------------------------------------------------------------

/**
 * Копит части из событий и отдаёт их одной пачкой через `delayMs` после
 * первого: сообщение чата шлёт и событие чата, и уведомление — запрос один.
 */
export function createPartGlue(
  flush: (parts: ShellPart[]) => void,
  delayMs: number = EVENT_GLUE_MS,
  schedule: (run: () => void, ms: number) => void = (run, ms) => void setTimeout(run, ms),
) {
  const waiting = new Set<ShellPart>();
  return (parts: readonly ShellPart[]) => {
    const first = waiting.size === 0;
    parts.forEach((p) => waiting.add(p));
    if (!first || waiting.size === 0) return;
    schedule(() => {
      const batch = SHELL_PARTS.filter((p) => waiting.has(p));
      waiting.clear();
      flush(batch);
    }, delayMs);
  };
}
