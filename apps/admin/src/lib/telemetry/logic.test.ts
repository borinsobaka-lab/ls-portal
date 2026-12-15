import { describe, expect, test } from "bun:test";

import {
  describeError,
  deviceClass,
  LIMITS,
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
  trimStack,
  type TelemetryEvent,
} from "./logic";

const event = (over: Partial<TelemetryEvent> = {}): TelemetryEvent => ({
  kind: "nav",
  name: "nav",
  value: 100,
  route: "/_authenticated/tasks/$number",
  version: "1.50",
  device: "desktop",
  ...over,
});

describe("страница и устройство", () => {
  test("шаблон маршрута — id самого глубокого маршрута, без номеров", () => {
    expect(
      routeTemplate([
        { routeId: "__root__" },
        { routeId: "/_authenticated" },
        { routeId: "/_authenticated/tasks/$number" },
      ]),
    ).toBe("/_authenticated/tasks/$number");
    expect(routeTemplate([{ routeId: "__root__" }])).toBe("/");
    expect(routeTemplate([])).toBe("");
    expect(routeTemplate([{ routeId: "/" + "a".repeat(300) }]).length).toBe(120);
  });

  test("телефон — сенсорный экран с короткой стороной до 768", () => {
    expect(deviceClass(true, 390)).toBe("phone");
    expect(deviceClass(true, 820)).toBe("desktop");
    expect(deviceClass(false, 390)).toBe("desktop");
  });
});

describe("ошибки", () => {
  test("текст — с именем ошибки, без номеров, идентификаторов, почты и параметров адресов", () => {
    const info = describeError(
      new TypeError(
        "Задача 123456 не найдена: 0b9d2c6e-1a2b-4c3d-8e9f-001122334455, anna@example.com, https://portal.example/tasks/15?token=abc#x",
      ),
    );
    expect(info?.message).toBe(
      "TypeError: Задача <n> не найдена: <id>, <почта>, https://portal.example/tasks/15",
    );
    expect(describeError(new Error("Обычная"))?.message).toBe("Обычная");
  });

  test("одинаковые ошибки с разными номерами — один текст", () => {
    const a = describeError(new Error("Строка 1700000000001 не сохранена"));
    const b = describeError(new Error("Строка 1700000000002 не сохранена"));
    expect(a?.message).toBe(b?.message);
  });

  test("строка, объект с message, непонятное значение", () => {
    expect(describeError("Что-то сломалось")?.message).toBe("Что-то сломалось");
    expect(describeError({ message: "permission denied", code: "42501" })?.message).toBe(
      "permission denied",
    );
    expect(describeError({ foo: 1 })?.message).toBe("Необработанное отклонение без текста");
    expect(describeError(42)?.message).toBe("Необработанное отклонение без текста");
  });

  test("не ошибка: кусок прежней сборки, шум, пусто", () => {
    expect(
      describeError(new TypeError("Failed to fetch dynamically imported module: /assets/a.js")),
    ).toBeNull();
    expect(describeError("Script error.")).toBeNull();
    expect(describeError(new Error("ResizeObserver loop limit exceeded"))).toBeNull();
    expect(describeError(new DOMException("The user aborted a request.", "AbortError"))).toBeNull();
    expect(describeError(null)).toBeNull();
    expect(describeError(undefined)).toBeNull();
    expect(describeError("")).toBeNull();
  });

  test("длинный текст обрезается", () => {
    expect(describeError(new Error("я".repeat(1000)))?.message.length).toBe(LIMITS.message);
  });

  test("стек: без адреса сайта и параметров, до 12 строк и предела длины", () => {
    const stack = [
      "Error: x",
      "    at save (https://portal.example/assets/tasks-abc.js?v=2:10:5)",
      ...Array.from(
        { length: 30 },
        (_, i) => `    at f${i} (https://portal.example/assets/v.js:1:${i})`,
      ),
    ].join("\n");
    const out = trimStack(stack);
    expect(out.split("\n").length).toBe(12);
    expect(out).not.toContain("Error: x");
    expect(
      trimStack("save@https://portal.example/a.js:1:2\nload@https://portal.example/b.js:3:4"),
    ).toBe("save@/a.js:1:2\nload@/b.js:3:4");
    expect(out).toContain("at save (/assets/tasks-abc.js:10:5)");
    expect(out).not.toContain("portal.example");
    expect(trimStack("x".repeat(5000)).length).toBe(LIMITS.stack);
  });
});

describe("запросы к базе", () => {
  test("имя — функция или таблица, без параметров", () => {
    expect(requestName("https://db.example/rest/v1/rpc/task_list")).toBe("rpc/task_list");
    expect(requestName("https://db.example/rest/v1/profiles?select=*&id=eq.15")).toBe("profiles");
    expect(requestName("https://db.example/rest/v1/rpc/task_get?x=1")).toBe("rpc/task_get");
  });

  test("не запрос к базе и сама отправка замеров — не считаются", () => {
    expect(requestName("https://db.example/auth/v1/user")).toBeNull();
    expect(requestName("https://db.example/storage/v1/object/a.png")).toBeNull();
    expect(requestName("https://db.example/rest/v1/")).toBeNull();
    expect(requestName("https://db.example/rest/v1/rpc/portal_telemetry_submit")).toBeNull();
  });

  test("медленные — все с весом 1, до предела за сеанс", () => {
    const state = newRequestSampler();
    expect(sampleRequest(state, LIMITS.slowMs, 0.99)).toBe(1);
    expect(sampleRequest(state, 5000, 0.99)).toBe(1);
    for (let i = 2; i < LIMITS.slowPerSession; i++) sampleRequest(state, 900, 0.99);
    expect(sampleRequest(state, 900, 0)).toBeNull();
  });

  test("быстрые — каждый 20-й с весом 20, потом каждый 100-й с весом 100", () => {
    const state = newRequestSampler();
    expect(sampleRequest(state, 100, 0.5)).toBeNull();
    expect(sampleRequest(state, 100, 0.05)).toBeNull();
    expect(sampleRequest(state, 100, 0.049)).toBe(20);
    for (let i = 1; i < LIMITS.fastSamples; i++) expect(sampleRequest(state, 100, 0)).toBe(20);
    expect(sampleRequest(state, 100, 0.02)).toBeNull();
    expect(sampleRequest(state, 100, 0.009)).toBe(100);
  });

  test("веса сходятся с числом запросов", () => {
    const state = newRequestSampler();
    // Детерминированная «случайность»: равномерно по 0…1.
    let total = 0;
    const N = 20_000;
    for (let i = 0; i < N; i++) total += sampleRequest(state, 100, ((i * 7919) % 1000) / 1000) ?? 0;
    expect(Math.abs(total - N) / N).toBeLessThan(0.05);
  });
});

describe("переходы", () => {
  test("первый и каждый пятый, не больше предела за сеанс", () => {
    const state = newNavSampler();
    const taken = Array.from({ length: 12 }, () => sampleNav(state));
    expect(taken.map((t, i) => (t ? i : -1)).filter((i) => i >= 0)).toEqual([0, 5, 10]);
    let count = 3;
    for (let i = 0; i < 1000; i++) if (sampleNav(state)) count += 1;
    expect(count).toBe(LIMITS.navPerSession);
  });
});

describe("показатели загрузки", () => {
  test("CLS — худшая серия сдвигов, а не сумма всех", () => {
    const cls = newClsTracker();
    expect(cls.add({ startTime: 100, value: 0.05 })).toBe(true);
    expect(cls.add({ startTime: 600, value: 0.05 })).toBe(true);
    // Пауза больше секунды — новая серия, она меньше.
    expect(cls.add({ startTime: 3000, value: 0.03 })).toBe(false);
    expect(cls.value).toBeCloseTo(0.1, 5);
    expect(cls.add({ startTime: 3500, value: 0.2 })).toBe(true);
    expect(cls.value).toBeCloseTo(0.23, 5);
  });

  test("CLS — серия не дольше 5 секунд", () => {
    const cls = newClsTracker();
    for (let t = 0; t <= 6000; t += 900) cls.add({ startTime: t, value: 0.01 });
    expect(cls.value).toBeCloseTo(0.06, 5);
  });

  test("INP — самое долгое действие, события одного действия — одно", () => {
    const inp = newInpTracker<string>();
    expect(inp.result()).toBeNull();
    inp.add({ interactionId: 1, duration: 80 }, "/a");
    inp.add({ interactionId: 1, duration: 120 }, "/a");
    inp.add({ interactionId: 2, duration: 300 }, "/b");
    inp.add({ interactionId: 0, duration: 9000 }, "/c");
    expect(inp.result()).toEqual({ duration: 300, tag: "/b" });
  });

  test("INP — после 50 действий худшее не в счёт", () => {
    const inp = newInpTracker();
    for (let i = 1; i <= 60; i++) inp.add({ interactionId: i, duration: 50 + i }, undefined);
    expect(inp.result()?.duration).toBe(109);
  });

  test("округление: миллисекунды — целые, CLS — до тысячных", () => {
    expect(roundValue("LCP", 1234.56)).toBe(1235);
    expect(roundValue("CLS", 0.12345)).toBe(0.123);
  });
});

describe("очередь", () => {
  test("одинаковая ошибка за сеанс — один раз, даже после отправки", () => {
    const queue = newQueue();
    expect(queue.add(event({ kind: "error", name: "Сломалось" }))).toBe(true);
    expect(queue.add(event({ kind: "error", name: "Сломалось" }))).toBe(false);
    expect(queue.take().length).toBe(1);
    expect(queue.add(event({ kind: "error", name: "Сломалось" }))).toBe(false);
    expect(queue.add(event({ kind: "error", name: "Другое" }))).toBe(true);
  });

  test("разных ошибок за сеанс — не больше предела", () => {
    const queue = newQueue();
    let taken = 0;
    for (let i = 0; i < 100; i++)
      if (queue.add(event({ kind: "error", name: `Ошибка ${i}` }))) taken++;
    expect(taken).toBe(LIMITS.errorsPerSession);
  });

  test("очередь ограничена, пачка — до 50 событий", () => {
    const queue = newQueue();
    for (let i = 0; i < 500; i++) queue.add(event({ value: i }));
    expect(queue.size).toBe(LIMITS.queue);
    const batch = queue.take();
    expect(batch.length).toBe(LIMITS.batch);
    expect(batch[0].value).toBe(0);
    expect(queue.size).toBe(LIMITS.queue - LIMITS.batch);
    queue.clear();
    expect(queue.take()).toEqual([]);
  });

  test("пачка не больше предела размера тела", () => {
    const queue = newQueue();
    for (let i = 0; i < 40; i++)
      queue.add(event({ kind: "error", name: `Ошибка ${i}`, stack: "s".repeat(LIMITS.stack) }));
    const batch = queue.take();
    expect(batch.length).toBeLessThan(30);
    expect(JSON.stringify(batch).length * 2).toBeLessThanOrEqual(LIMITS.batchBytes + 2500);
    expect(batch.length + queue.size).toBe(LIMITS.errorsPerSession);
  });
});
