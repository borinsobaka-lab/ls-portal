import { describe, expect, test } from "bun:test";

import {
  formatMetric,
  formatMs,
  formatShare,
  pageRows,
  rateMetric,
  rateRequestMs,
  rateSlowShare,
  requestLabel,
  routeLabel,
  slowShare,
  type PageStat,
} from "./report";

const stat = (over: Partial<PageStat>): PageStat => ({
  route: "/_authenticated/tasks/$number",
  device: "desktop",
  metric: "LCP",
  n: 10,
  p50: 1000,
  p75: 2000,
  p95: 5000,
  ...over,
});

describe("отчёт «Скорость и ошибки»", () => {
  test("страница — без служебной части, параметры многоточием", () => {
    expect(routeLabel("/_authenticated/tasks/$number")).toBe("/tasks/…");
    expect(routeLabel("/_authenticated/kb/$baseId/$nodeId")).toBe("/kb/…/…");
    expect(routeLabel("/_authenticated/chats/")).toBe("/chats");
    expect(routeLabel("/auth")).toBe("/auth");
    expect(routeLabel("/")).toBe("/");
    expect(routeLabel("")).toBe("/");
  });

  test("оценка показателя по порогам", () => {
    expect(rateMetric("LCP", 2500)).toBe("good");
    expect(rateMetric("LCP", 3000)).toBe("mid");
    expect(rateMetric("LCP", 4000)).toBe("bad");
    expect(rateMetric("CLS", 0.05)).toBe("good");
    expect(rateMetric("CLS", 0.3)).toBe("bad");
    expect(rateMetric("nav", 500)).toBe("mid");
    expect(rateMetric("LCP", null)).toBeNull();
    expect(rateMetric("FOO", 1)).toBeNull();
  });

  test("оценка запроса и доли медленных", () => {
    expect(rateRequestMs(100)).toBe("good");
    expect(rateRequestMs(400)).toBe("mid");
    expect(rateRequestMs(800)).toBe("bad");
    expect(rateSlowShare(0)).toBe("good");
    expect(rateSlowShare(0.02)).toBe("mid");
    expect(rateSlowShare(0.05)).toBe("bad");
    expect(slowShare({ name: "x", n: 200, samples: 20, p50: 1, p95: 1, max: 1, slow: 10 })).toBe(
      0.05,
    );
    expect(slowShare({ name: "x", n: 0, samples: 0, p50: 1, p95: 1, max: 1, slow: 0 })).toBe(0);
  });

  test("числа по-русски", () => {
    expect(formatMs(349.6)).toBe("350 мс");
    expect(formatMs(1234)).toBe("1,2 с");
    expect(formatMs(12_400)).toBe("12 с");
    expect(formatMs(null)).toBe("—");
    expect(formatMetric("CLS", 0.123)).toBe("0,12");
    expect(formatMetric("LCP", 2500)).toBe("2,5 с");
    expect(formatMetric("INP", undefined)).toBe("—");
    expect(formatShare(0)).toBe("0 %");
    expect(formatShare(0.0004)).toBe("< 0,1 %");
    expect(formatShare(0.034)).toBe("3,4 %");
    expect(formatShare(0.25)).toBe("25 %");
  });

  test("имя запроса — функция или таблица", () => {
    expect(requestLabel("rpc/task_list")).toEqual({ title: "task_list", kind: "Функция" });
    expect(requestLabel("profiles")).toEqual({ title: "profiles", kind: "Таблица" });
  });

  test("строки страниц: выбранное устройство и перцентиль, худшие — первыми", () => {
    const rows = pageRows(
      [
        stat({}),
        stat({ metric: "nav", n: 40, p50: 100, p75: 200, p95: 900 }),
        stat({ metric: "FOO" }),
        stat({ device: "phone", p75: 9000 }),
        stat({ route: "/_authenticated/chats/", n: 500, p75: 1500 }),
        stat({ route: "/_authenticated/calendar/", n: 3, p75: 6000 }),
      ],
      "desktop",
      "p75",
    );
    expect(rows.map((r) => r.label)).toEqual(["/calendar", "/chats", "/tasks/…"]);
    const tasks = rows[2];
    expect(tasks.values).toEqual({ LCP: 2000, nav: 200 });
    expect(tasks.counts).toEqual({ LCP: 10, nav: 40 });
    expect(tasks.n).toBe(40);
    expect(tasks.worst).toBe("good");
    expect(rows[0].worst).toBe("bad");

    const phone = pageRows([stat({}), stat({ device: "phone", p95: 9000 })], "phone", "p95");
    expect(phone).toHaveLength(1);
    expect(phone[0].values.LCP).toBe(9000);
  });
});
