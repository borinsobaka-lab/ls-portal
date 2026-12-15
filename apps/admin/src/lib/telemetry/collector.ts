/**
 * Сборщик замеров — отдельный кусок сборки, грузится в простое после
 * загрузки страницы (boot.ts). Что собирает:
 *
 * - ошибки окна и экрана «Страница не загрузилась» — одинаковые за сеанс
 *   один раз;
 * - показатели загрузки страницы (LCP, CLS, INP, TTFB) — один набор на
 *   загрузку, уходит при первом уходе с вкладки;
 * - переходы между разделами — от начала перехода до отрисовки страницы,
 *   выборочно;
 * - запросы к базе — медленные все, быстрые выборочно.
 *
 * Отправка — пачками раз в 30 секунд и при уходе со страницы, только
 * вошедшему человеку; сбой отправки — молча. Правила отбора — logic.ts.
 */
import type { AnyRouter } from "@tanstack/react-router";

import { supabase } from "@/integrations/supabase/client";
import { SUPABASE_ANON_KEY, SUPABASE_URL } from "@/integrations/supabase/env";
import { runningVersion } from "@/lib/running-version";
import { attachCollector, type RawEvent } from "./boot";
import {
  describeError,
  deviceClass,
  newClsTracker,
  newInpTracker,
  newNavSampler,
  newQueue,
  newRequestSampler,
  requestName,
  roundValue,
  routeTemplate,
  sampleNav,
  sampleRequest,
  type TelemetryEvent,
  type TelemetryKind,
} from "./logic";

const FLUSH_MS = 30_000;

type LayoutShiftEntry = PerformanceEntry & { value: number; hadRecentInput: boolean };
type InteractionEntry = PerformanceEntry & { interactionId?: number };

let started = false;

export function startCollector(router: AnyRouter): void {
  if (started) return;
  started = true;

  const queue = newQueue();
  const requests = newRequestSampler();
  const navs = newNavSampler();
  const device = deviceClass(
    window.matchMedia("(pointer: coarse)").matches,
    Math.min(window.screen.width, window.screen.height),
  );
  const route = () => routeTemplate(router.state.matches);

  const add = (
    kind: TelemetryKind,
    name: string,
    value: number | undefined,
    extra: Partial<TelemetryEvent> = {},
  ) => {
    queue.add({
      kind,
      name,
      value: value === undefined ? undefined : roundValue(name, value),
      route: route(),
      version: runningVersion(),
      device,
      ...extra,
    });
  };

  // --- Вошедший человек: без него ничего не отправляется.
  let token: string | null = null;
  supabase.auth.onAuthStateChange((_event, session) => {
    token = session?.access_token ?? null;
    if (!token) queue.clear();
  });

  const flush = () => {
    if (!token) {
      queue.clear();
      return;
    }
    const batch = queue.take();
    if (batch.length === 0) return;
    // Напрямую, а не через клиент Supabase: keepalive доводит запрос и после
    // закрытия вкладки, а замер запросов (timedFetch) эту отправку не видит.
    fetch(`${SUPABASE_URL}/rest/v1/rpc/portal_telemetry_submit`, {
      method: "POST",
      keepalive: true,
      headers: {
        "Content-Type": "application/json",
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ p_events: batch }),
    }).catch(() => {});
  };

  // --- Ошибки и запросы к базе (сырьё копит boot.ts).
  attachCollector((event: RawEvent) => {
    if (event.t === "error") {
      const info = describeError(event.error);
      if (info) add("error", info.message, undefined, { stack: info.stack });
      return;
    }
    const name = requestName(event.url);
    if (!name) return;
    const weight = sampleRequest(requests, event.ms, Math.random());
    if (weight !== null) add("rpc", name, event.ms, { weight });
  });

  // --- Переходы между разделами: от начала до первого кадра новой страницы.
  let navFrom: number | null = null;
  let lcpOpen = true;
  router.subscribe("onBeforeNavigate", (e) => {
    // LCP — показатель первой страницы: после перехода крупное содержимое
    // новой страницы к загрузке уже не относится.
    if (e.pathChanged) lcpOpen = false;
    navFrom = e.pathChanged && document.visibilityState === "visible" ? performance.now() : null;
  });
  router.subscribe("onRendered", () => {
    const from = navFrom;
    navFrom = null;
    if (from === null || !sampleNav(navs)) return;
    requestAnimationFrame(() => {
      // Вкладку свернули посреди перехода — кадры стояли, замер не годится.
      if (document.visibilityState === "visible") add("nav", "nav", performance.now() - from);
    });
  });

  // --- Показатели загрузки страницы.
  const landing = route();
  const cls = newClsTracker();
  const inp = newInpTracker<string>();
  let lcp = 0;
  let clsRoute = landing;
  const observe = (
    type: string,
    onEntry: (entry: PerformanceEntry) => void,
    options: PerformanceObserverInit = {},
  ) => {
    try {
      if (!PerformanceObserver.supportedEntryTypes.includes(type)) return;
      new PerformanceObserver((list) => list.getEntries().forEach(onEntry)).observe({
        type,
        buffered: true,
        ...options,
      });
    } catch {
      // Браузер этот показатель не отдаёт — остаёмся без него.
    }
  };
  observe("largest-contentful-paint", (entry) => {
    if (lcpOpen) lcp = entry.startTime;
  });
  observe("layout-shift", (entry) => {
    const shift = entry as LayoutShiftEntry;
    if (!shift.hadRecentInput && cls.add(shift)) clsRoute = route();
  });
  observe(
    "event",
    (entry) => {
      const id = (entry as InteractionEntry).interactionId;
      if (id) inp.add({ interactionId: id, duration: entry.duration }, route());
    },
    { durationThreshold: 40 } as PerformanceObserverInit,
  );

  // Страница открыта в фоновой вкладке — браузер рисовал её вполсилы, такой
  // набор показателей в отчёт не идёт.
  let vitalsSent = document.visibilityState === "hidden";
  const sendVitals = () => {
    if (vitalsSent) return;
    vitalsSent = true;
    const nav = performance.getEntriesByType("navigation")[0] as
      | PerformanceNavigationTiming
      | undefined;
    if (nav && nav.responseStart > 0) add("vital", "TTFB", nav.responseStart, { route: landing });
    if (lcp > 0) add("vital", "LCP", lcp, { route: landing });
    if (PerformanceObserver.supportedEntryTypes?.includes("layout-shift"))
      add("vital", "CLS", cls.value, { route: clsRoute });
    const worst = inp.result();
    if (worst) add("vital", "INP", worst.duration, { route: worst.tag });
  };

  // --- Отправка.
  const leave = () => {
    sendVitals();
    flush();
  };
  window.setInterval(flush, FLUSH_MS);
  window.addEventListener("pagehide", leave);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") leave();
  });
}
