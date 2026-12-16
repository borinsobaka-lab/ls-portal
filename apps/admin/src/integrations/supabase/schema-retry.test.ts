import { describe, expect, test } from "bun:test";

import { withSchemaRetry } from "./schema-retry";

const REST = "https://api.example.ru/rest/v1/rpc/acad_access";
const cacheMiss = () =>
  new Response(
    JSON.stringify({
      code: "PGRST002",
      message: "Could not query the database for the schema cache. Retrying.",
    }),
    {
      status: 503,
    },
  );

function fakeFetch(responses: (() => Response)[]) {
  const calls: string[] = [];
  const fn = (async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return responses[Math.min(calls.length - 1, responses.length - 1)]();
  }) as typeof fetch;
  return { fn, calls };
}

describe("withSchemaRetry", () => {
  test("повторяет PGRST002, пока база не ответит", async () => {
    const f = fakeFetch([cacheMiss, cacheMiss, () => new Response("[]", { status: 200 })]);
    const res = await withSchemaRetry(f.fn, [0, 0, 0])(REST, { method: "POST", body: "{}" });
    expect(res.status).toBe(200);
    expect(f.calls.length).toBe(3);
  });

  test("после всех попыток отдаёт последний ответ", async () => {
    const f = fakeFetch([cacheMiss]);
    const res = await withSchemaRetry(f.fn, [0, 0])(REST);
    expect(res.status).toBe(503);
    expect(f.calls.length).toBe(3);
  });

  test("другие ошибки не повторяет", async () => {
    const f = fakeFetch([() => new Response(JSON.stringify({ code: "42501" }), { status: 401 })]);
    await withSchemaRetry(f.fn, [0, 0])(REST);
    const g = fakeFetch([() => new Response("bad gateway", { status: 503 })]);
    await withSchemaRetry(g.fn, [0, 0])(REST);
    expect(f.calls.length).toBe(1);
    expect(g.calls.length).toBe(1);
  });

  test("не трогает запросы не к /rest/v1/", async () => {
    const f = fakeFetch([cacheMiss]);
    await withSchemaRetry(f.fn, [0, 0])("https://api.example.ru/auth/v1/token");
    expect(f.calls.length).toBe(1);
  });

  test("отмена прерывает ожидание", async () => {
    const f = fakeFetch([cacheMiss]);
    const ctrl = new AbortController();
    const p = withSchemaRetry(f.fn, [10_000])(REST, { signal: ctrl.signal });
    setTimeout(() => ctrl.abort(), 10);
    await expect(p).rejects.toBeDefined();
    expect(f.calls.length).toBe(1);
  });
});
