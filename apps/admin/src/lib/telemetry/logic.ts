/**
 * Логика сбора замеров без браузера (тест — logic.test.ts): что считать
 * ошибкой, как назвать запрос, какой замер записать, как собрать показатели
 * загрузки. Сам сбор — collector.ts.
 */
import { isStaleChunkError } from "@/lib/update-check";

export type TelemetryKind = "error" | "vital" | "nav" | "rpc";
export type DeviceClass = "phone" | "desktop";

/** Событие, как его принимает база (portal_telemetry_submit). */
export type TelemetryEvent = {
  kind: TelemetryKind;
  name: string;
  value?: number;
  weight?: number;
  route: string;
  version: string;
  device: DeviceClass;
  stack?: string;
};

export const LIMITS = {
  /** Событий за одну отправку (столько же принимает база). */
  batch: 50,
  /** Предел размера тела: запрос при уходе со страницы (keepalive) — до 64 КБ. */
  batchBytes: 40_000,
  /** Очередь между отправками; лишнее отбрасывается. */
  queue: 200,
  message: 200,
  stack: 1000,
  /** Разных ошибок за сеанс. */
  errorsPerSession: 30,
  /** Записывается каждый N-й переход, не больше navPerSession за сеанс. */
  navEvery: 5,
  navPerSession: 30,
  /** Запрос от стольких миллисекунд — медленный, записывается всегда. */
  slowMs: 800,
  /** Медленных запросов за сеанс. */
  slowPerSession: 100,
  /** Быстрые: каждый 20-й, после fastSamples записанных — каждый 100-й. */
  fastRate: 20,
  fastSamples: 20,
  fastRateLate: 100,
} as const;

// ---------------------------------------------------------------------------
// Страница и устройство

/**
 * Шаблон маршрута открытой страницы — id самого глубокого маршрута TanStack
 * (`/_authenticated/tasks/$number`): без номеров и параметров адреса.
 */
export function routeTemplate(matches: readonly { routeId: string }[]): string {
  const id = matches[matches.length - 1]?.routeId ?? "";
  return id === "__root__" ? "/" : id.slice(0, 120);
}

/** Телефон — сенсорный экран с короткой стороной меньше 768 точек. */
export function deviceClass(coarsePointer: boolean, shortSide: number): DeviceClass {
  return coarsePointer && shortSide < 768 ? "phone" : "desktop";
}

// ---------------------------------------------------------------------------
// Ошибки

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const URL_TAIL = /(https?:\/\/[^\s?#)]*)[?#][^\s):]*/g;
const EMAIL = /[\w.+-]+@[\w-]+(\.[\w-]+)+/g;

/** Без параметров адресов, почты и идентификаторов. */
function scrub(text: string): string {
  return text.replace(URL_TAIL, "$1").replace(EMAIL, "<почта>").replace(UUID, "<id>");
}

/** Шум, который ошибкой портала не считается. */
const NOISE = [
  // Чужой скрипт (расширение браузера): текста и стека нет.
  /^Script error\.?$/i,
  /ResizeObserver loop/i,
  // Отменённые запросы и переходы.
  /AbortError|The user aborted a request|signal is aborted/i,
];

export type ErrorInfo = { message: string; stack?: string };

/**
 * Ошибка для отчёта: короткий текст (по нему ошибки группируются — без
 * номеров и идентификаторов) и стек. null — не считать: загрузка куска после
 * выкладки (lib/update-check.ts), шум, пустое значение.
 */
export function describeError(error: unknown): ErrorInfo | null {
  if (error === null || error === undefined || error === "") return null;
  if (isStaleChunkError(error)) return null;
  let raw: string;
  let stack: string | undefined;
  if (error instanceof Error) {
    raw = error.name && error.name !== "Error" ? `${error.name}: ${error.message}` : error.message;
    stack = error.stack;
  } else if (typeof error === "string") {
    raw = error;
  } else if (typeof error === "object" && "message" in error && typeof error.message === "string") {
    // Ошибка Supabase и подобные объекты.
    raw = error.message;
  } else {
    raw = "Необработанное отклонение без текста";
  }
  if (NOISE.some((re) => re.test(raw))) return null;
  const message = scrub(raw)
    // Длинные числа (номера, метки времени) — одной меткой: иначе каждая
    // ошибка была бы своей группой.
    .replace(/\d{4,}/g, "<n>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, LIMITS.message);
  if (!message) return null;
  return { message, stack: stack ? trimStack(stack) : undefined };
}

/**
 * Стек: только строки вызовов (первая строка Chrome повторяет текст ошибки —
 * он уже есть в имени), без параметров адресов и адреса сайта, до предела.
 */
export function trimStack(stack: string): string {
  const lines = scrub(stack)
    .replace(/https?:\/\/[^/\s)]+/g, "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const frames = lines.filter((line) => line.startsWith("at ") || line.includes("@"));
  return (frames.length > 0 ? frames : lines).slice(0, 12).join("\n").slice(0, LIMITS.stack);
}

// ---------------------------------------------------------------------------
// Запросы к базе

/**
 * Имя запроса к базе по адресу: `rpc/<функция>` или имя таблицы; без
 * параметров. null — не запрос к базе или сама отправка замеров.
 */
export function requestName(url: string): string | null {
  const m = /\/rest\/v1\/(rpc\/)?([A-Za-z0-9_]{1,80})(?:[?#]|$)/.exec(url);
  if (!m) return null;
  const name = (m[1] ?? "") + m[2];
  return name === "rpc/portal_telemetry_submit" ? null : name;
}

export type RequestSampler = { fast: number; slow: number };

export const newRequestSampler = (): RequestSampler => ({ fast: 0, slow: 0 });

/**
 * Записать ли замер запроса и с каким весом (сколько запросов стоит за
 * строкой отчёта). Медленные — все (вес 1, до предела за сеанс); быстрые —
 * в среднем каждый 20-й (вес 20), после первых двадцати записанных — каждый
 * 100-й: вкладка, открытая весь день, не заваливает базу. Отбор случайный
 * (`random` — число 0…1), а не по счёту: опросы раз в минуту иначе попадали
 * бы в отчёт или всегда, или никогда.
 */
export function sampleRequest(state: RequestSampler, ms: number, random: number): number | null {
  if (ms >= LIMITS.slowMs) {
    if (state.slow >= LIMITS.slowPerSession) return null;
    state.slow += 1;
    return 1;
  }
  const rate = state.fast >= LIMITS.fastSamples ? LIMITS.fastRateLate : LIMITS.fastRate;
  if (random >= 1 / rate) return null;
  state.fast += 1;
  return rate;
}

// ---------------------------------------------------------------------------
// Переходы

export type NavSampler = { seen: number; taken: number };

export const newNavSampler = (): NavSampler => ({ seen: 0, taken: 0 });

/** Замерять ли этот переход: первый и каждый пятый, до предела за сеанс. */
export function sampleNav(state: NavSampler): boolean {
  const index = state.seen;
  state.seen += 1;
  if (state.taken >= LIMITS.navPerSession || index % LIMITS.navEvery !== 0) return false;
  state.taken += 1;
  return true;
}

// ---------------------------------------------------------------------------
// Показатели загрузки

/**
 * CLS — сдвиги вёрстки: самая большая «серия» сдвигов (сдвиги идут не реже
 * раза в секунду, серия — не дольше 5 секунд), как считает Chrome.
 */
export function newClsTracker() {
  let value = 0;
  let windowValue = 0;
  let windowStart = 0;
  let last = 0;
  return {
    /** true — показатель вырос (сдвиг попал в худшую серию). */
    add(entry: { startTime: number; value: number }): boolean {
      if (
        windowValue > 0 &&
        entry.startTime - last < 1000 &&
        entry.startTime - windowStart < 5000
      ) {
        windowValue += entry.value;
      } else {
        windowValue = entry.value;
        windowStart = entry.startTime;
      }
      last = entry.startTime;
      if (windowValue <= value) return false;
      value = windowValue;
      return true;
    },
    get value() {
      return value;
    },
  };
}

/**
 * INP — отклик на действия: самое долгое действие человека за загрузку
 * (после 50 действий одно худшее на каждые 50 не в счёт, как у Chrome).
 * Считаются действия от 40 мс — быстрее браузер не сообщает.
 */
export function newInpTracker<T = undefined>() {
  const KEEP = 10;
  let worst: { id: number; duration: number; tag: T }[] = [];
  let count = 0;
  return {
    /** tag — что запомнить о действии (страница, где оно было). */
    add(entry: { interactionId: number; duration: number }, tag: T): void {
      if (!entry.interactionId) return;
      const same = worst.find((w) => w.id === entry.interactionId);
      if (same) {
        if (entry.duration > same.duration) same.duration = entry.duration;
      } else {
        count += 1;
        worst.push({ id: entry.interactionId, duration: entry.duration, tag });
      }
      worst = worst.sort((a, b) => b.duration - a.duration).slice(0, KEEP);
    },
    /** null — заметных действий не было. */
    result(): { duration: number; tag: T } | null {
      const pick = worst[Math.min(worst.length - 1, Math.floor(count / 50))];
      return pick ? { duration: pick.duration, tag: pick.tag } : null;
    },
  };
}

// ---------------------------------------------------------------------------
// Очередь и отправка

/** Очередь замеров между отправками и «уже было» для ошибок сеанса. */
export function newQueue() {
  let items: TelemetryEvent[] = [];
  const errors = new Set<string>();
  return {
    /** false — не взято: очередь полна, ошибка уже была или их слишком много. */
    add(event: TelemetryEvent): boolean {
      if (event.kind === "error") {
        if (errors.has(event.name) || errors.size >= LIMITS.errorsPerSession) return false;
        errors.add(event.name);
      }
      if (items.length >= LIMITS.queue) return false;
      items.push(event);
      return true;
    },
    /** Следующая пачка: до 50 событий и до предела размера тела. */
    take(): TelemetryEvent[] {
      const batch: TelemetryEvent[] = [];
      let bytes = 0;
      while (items.length > 0 && batch.length < LIMITS.batch) {
        // Кириллица в UTF-8 — два байта на знак: считаем с запасом.
        const size = JSON.stringify(items[0]).length * 2;
        if (batch.length > 0 && bytes + size > LIMITS.batchBytes) break;
        bytes += size;
        batch.push(items[0]);
        items = items.slice(1);
      }
      return batch;
    },
    clear(): void {
      items = [];
    },
    get size() {
      return items.length;
    },
  };
}

/** Число для отправки: миллисекунды — целые, CLS — до тысячных. */
export function roundValue(name: string, value: number): number {
  return name === "CLS" ? Math.round(value * 1000) / 1000 : Math.round(value);
}
