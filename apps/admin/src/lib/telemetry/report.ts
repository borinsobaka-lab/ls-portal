/**
 * Отчёт «Скорость и ошибки» (routes/_authenticated/portal-speed.tsx): типы
 * ответа RPC `portal_telemetry_overview`, подписи показателей, пороги
 * «хорошо / терпимо / медленно» и сборка строк таблиц. Без React — тест
 * report.test.ts.
 */
import type { DeviceClass } from "./logic";

export type PageStat = {
  route: string;
  device: DeviceClass;
  metric: string;
  n: number;
  p50: number;
  p75: number;
  p95: number;
};

export type RequestStat = {
  name: string;
  /** Сколько раз вызван — оценка по выборке. */
  n: number;
  samples: number;
  p50: number;
  p95: number;
  max: number;
  /** Сколько раз шёл от 800 мс. */
  slow: number;
};

export type ErrorStat = {
  message: string;
  n: number;
  users: number;
  first_at: string;
  last_at: string;
  versions: string[] | null;
  routes: string[] | null;
  devices: DeviceClass[] | null;
  stack: string | null;
};

export type TelemetryOverview = {
  days: number;
  since: string;
  events: number;
  pages: PageStat[];
  requests: RequestStat[];
  errors: ErrorStat[];
};

export const PERIODS = [
  { value: "day", label: "Сутки", days: 1 },
  { value: "week", label: "7 дней", days: 7 },
  { value: "month", label: "30 дней", days: 30 },
] as const;
export type Period = (typeof PERIODS)[number]["value"];
export const periodDays = (period: Period) => PERIODS.find((p) => p.value === period)?.days ?? 7;

export const PERCENTILES = [
  { value: "p50", label: "Обычно", title: "Половина замеров — не хуже этого" },
  { value: "p75", label: "3 из 4", title: "Три замера из четырёх — не хуже этого" },
  { value: "p95", label: "Худшие 5 %", title: "Так или хуже — у каждого двадцатого" },
] as const;
export type Percentile = (typeof PERCENTILES)[number]["value"];

export type Metric = "LCP" | "INP" | "CLS" | "TTFB" | "nav";
export type Rating = "good" | "mid" | "bad";

/**
 * Показатели страницы: подпись колонки, подсказка и пороги (до good —
 * хорошо, от bad — медленно). LCP, INP, CLS, TTFB — пороги Google; переход —
 * свои: раздел должен открываться без заметной паузы.
 */
export const METRICS: { key: Metric; label: string; tip: string; good: number; bad: number }[] = [
  {
    key: "LCP",
    label: "Загрузка",
    tip: "За сколько после открытия портала появилась самая крупная картинка или текст страницы. Хорошо — до 2,5 с, медленно — от 4 с.",
    good: 2500,
    bad: 4000,
  },
  {
    key: "nav",
    label: "Переход",
    tip: "Сколько проходит от нажатия на пункт меню или ссылку до появления новой страницы. Хорошо — до 0,3 с, медленно — от 1 с.",
    good: 300,
    bad: 1000,
  },
  {
    key: "INP",
    label: "Отклик",
    tip: "Самая долгая задержка между нажатием (или вводом) и ответом страницы на экране. Хорошо — до 0,2 с, медленно — от 0,5 с.",
    good: 200,
    bad: 500,
  },
  {
    key: "CLS",
    label: "Сдвиги",
    tip: "Насколько содержимое «прыгает» во время загрузки: 0 — стоит на месте. Хорошо — до 0,1, плохо — от 0,25.",
    good: 0.1,
    bad: 0.25,
  },
  {
    key: "TTFB",
    label: "Ответ сервера",
    tip: "Через сколько после открытия адреса сервер начал отдавать страницу. Хорошо — до 0,8 с, медленно — от 1,8 с.",
    good: 800,
    bad: 1800,
  },
];

const METRIC_BY_KEY = new Map(METRICS.map((m) => [m.key as string, m]));

export function rateMetric(metric: string, value: number | null | undefined): Rating | null {
  const m = METRIC_BY_KEY.get(metric);
  if (!m || value === null || value === undefined) return null;
  return value >= m.bad ? "bad" : value > m.good ? "mid" : "good";
}

/** Запрос к базе: от 800 мс — медленно, от 400 — терпимо. */
export const SLOW_REQUEST_MS = 800;
export function rateRequestMs(ms: number | null | undefined): Rating | null {
  if (ms === null || ms === undefined) return null;
  return ms >= SLOW_REQUEST_MS ? "bad" : ms >= SLOW_REQUEST_MS / 2 ? "mid" : "good";
}

/** Доля медленных вызовов запроса: от 5 % — плохо, от 1 % — терпимо. */
export function rateSlowShare(share: number): Rating {
  return share >= 0.05 ? "bad" : share >= 0.01 ? "mid" : "good";
}

const num = (value: number, digits: number) =>
  value.toLocaleString("ru-RU", { minimumFractionDigits: digits, maximumFractionDigits: digits });

/** «350 мс», «1,2 с», «12 с». */
export function formatMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return "—";
  if (ms < 1000) return `${Math.round(ms)} мс`;
  return `${num(ms / 1000, ms < 10_000 ? 1 : 0)} с`;
}

export function formatMetric(metric: string, value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  return metric === "CLS" ? num(value, 2) : formatMs(value);
}

/** «12 %», «0,4 %», меньше десятой процента — «< 0,1 %». */
export function formatShare(share: number): string {
  if (share <= 0) return "0 %";
  const pct = share * 100;
  if (pct < 0.1) return "< 0,1 %";
  return `${num(pct, pct < 10 ? 1 : 0)} %`;
}

/**
 * Страница по шаблону маршрута, как её видит человек: без служебной части,
 * параметры — многоточием (`/tasks/…`).
 */
export function routeLabel(route: string): string {
  const path = route
    .replace(/^\/_authenticated/, "")
    .split("/")
    .filter((part) => part !== "" && !part.startsWith("_"))
    .map((part) => (part.startsWith("$") ? "…" : part))
    .join("/");
  return `/${path}`;
}

/** Имя запроса: функция базы или таблица. */
export function requestLabel(name: string): { title: string; kind: "Функция" | "Таблица" } {
  return name.startsWith("rpc/")
    ? { title: name.slice(4), kind: "Функция" }
    : { title: name, kind: "Таблица" };
}

export type PageRow = {
  route: string;
  label: string;
  /** Замеров по самому частому показателю. */
  n: number;
  values: Partial<Record<Metric, number>>;
  counts: Partial<Record<Metric, number>>;
  /** Худшая оценка среди показателей — для порядка по умолчанию. */
  worst: Rating | null;
};

const RATING_ORDER: Record<Rating, number> = { good: 0, mid: 1, bad: 2 };

/** Строки «Страниц»: страница × показатели выбранного устройства и перцентиля. */
export function pageRows(pages: PageStat[], device: DeviceClass, pct: Percentile): PageRow[] {
  const rows = new Map<string, PageRow>();
  for (const stat of pages) {
    if (stat.device !== device || !METRIC_BY_KEY.has(stat.metric)) continue;
    const metric = stat.metric as Metric;
    let row = rows.get(stat.route);
    if (!row) {
      row = {
        route: stat.route,
        label: routeLabel(stat.route),
        n: 0,
        values: {},
        counts: {},
        worst: null,
      };
      rows.set(stat.route, row);
    }
    row.values[metric] = stat[pct];
    row.counts[metric] = stat.n;
    row.n = Math.max(row.n, stat.n);
    const rating = rateMetric(metric, stat[pct]);
    if (rating && (!row.worst || RATING_ORDER[rating] > RATING_ORDER[row.worst]))
      row.worst = rating;
  }
  return [...rows.values()].sort(
    (a, b) =>
      RATING_ORDER[b.worst ?? "good"] - RATING_ORDER[a.worst ?? "good"] ||
      b.n - a.n ||
      a.label.localeCompare(b.label),
  );
}

export const slowShare = (r: RequestStat) => (r.n > 0 ? r.slow / r.n : 0);
