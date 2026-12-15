/**
 * Сбор ошибок и замеров скорости портала — лёгкая часть, которая едет с
 * первой загрузкой (схема — db/migrations/2026-12-15_z_portal_telemetry.sql,
 * отчёт — «Управление» → «Скорость и ошибки»).
 *
 * Здесь только приём «сырья»: ошибки окна и длительности запросов к базе
 * (integrations/supabase/client.ts) складываются в небольшой буфер. Разбор,
 * замеры загрузки и переходов, отправка — `collector.ts`, отдельный кусок
 * сборки, который грузится в простое после загрузки страницы. Новое тяжёлое —
 * туда, не сюда: этот файл лежит в общем `app-core`.
 */
import type { AnyRouter } from "@tanstack/react-router";

export type RawEvent = { t: "error"; error: unknown } | { t: "request"; url: string; ms: number };

const BUFFER_LIMIT = 100;
const buffer: RawEvent[] = [];
let sink: ((event: RawEvent) => void) | null = null;
let started = false;

function push(event: RawEvent) {
  if (sink) sink(event);
  else if (buffer.length < BUFFER_LIMIT) buffer.push(event);
}

/** Ошибка, пойманная интерфейсом (экран «Страница не загрузилась»). */
export function reportError(error: unknown): void {
  if (typeof window !== "undefined") push({ t: "error", error });
}

/**
 * `fetch` клиента Supabase с замером длительности запросов к базе
 * (`/rest/v1/…`). Ответ и ошибки не трогает; на сервере — обычный `fetch`.
 */
export const timedFetch: typeof fetch = (input, init) => {
  const response = fetch(input, init);
  if (typeof window === "undefined") return response;
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (!url.includes("/rest/v1/")) return response;
  const from = performance.now();
  // Оборванные запросы (уход со страницы, отмена) замером не считаются.
  response.then(
    () => push({ t: "request", url, ms: performance.now() - from }),
    () => {},
  );
  return response;
};

/** Сборщик загрузился: дальше события идут ему, накопленное — сразу. */
export function attachCollector(next: (event: RawEvent) => void): void {
  sink = next;
  for (const event of buffer.splice(0)) next(event);
}

/**
 * Запуск в браузере (routes/__root.tsx), только в собранном портале: в
 * режиме разработки ошибки горячей замены были бы шумом.
 */
export function startTelemetry(router: AnyRouter): void {
  if (started || typeof window === "undefined" || !import.meta.env.PROD) return;
  started = true;
  window.addEventListener("error", (e) => push({ t: "error", error: e.error ?? e.message }));
  window.addEventListener("unhandledrejection", (e) => push({ t: "error", error: e.reason }));
  const load = () => {
    import("./collector").then(
      (m) => m.startCollector(router),
      () => {},
    );
  };
  const idle = () => {
    if ("requestIdleCallback" in window) window.requestIdleCallback(load, { timeout: 5000 });
    else setTimeout(load, 2000);
  };
  if (document.readyState === "complete") idle();
  else window.addEventListener("load", idle, { once: true });
}
