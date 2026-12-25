import { describe, expect, test } from "bun:test";

import { callSubject, REPEAT_NOTE, RepeatGuard, stableArgs, TtlCache } from "./calls";
import { isMoment } from "./tool";

describe("предмет действия для журнала", () => {
  test("id, номера и статусы — да, тексты — нет", () => {
    expect(
      callSubject({
        task_number: 15,
        status: "done",
        text: "секретный текст комментария",
        user_ids: ["a", "b"],
        title: "Название",
      }),
    ).toBe("task_number=15 status=done user_ids=a,b");
    expect(callSubject({ text: "привет" })).toBeNull();
  });
  test("длинный список сокращается", () => {
    const ids = Array.from({ length: 9 }, (_, i) => `u${i}`);
    expect(callSubject({ user_ids: ids })).toBe("user_ids=u0,u1,u2,u3,u4,…(9)");
  });
});

describe("повтор вызова", () => {
  test("порядок ключей не важен", () => {
    expect(stableArgs({ b: 1, a: [2, { d: 1, c: 2 }] })).toBe(
      stableArgs({ a: [2, { c: 2, d: 1 }], b: 1 }),
    );
  });
  test("тот же вызов за минуту не выполняется второй раз", async () => {
    const guard = new RepeatGuard(60_000);
    let runs = 0;
    const call = async () => ({ text: `ok ${++runs}`, isError: false });
    const first = await guard.run("k", 1000, call);
    const second = await guard.run("k", 30_000, call);
    const third = await guard.run("k", 70_000, call);
    expect(runs).toBe(2);
    expect(first.repeated).toBe(false);
    expect(second).toEqual({
      result: { text: "ok 1" + REPEAT_NOTE, isError: false },
      repeated: true,
    });
    expect(third.result.text).toBe("ok 2");
  });
  test("одновременный повтор ждёт первый вызов", async () => {
    const guard = new RepeatGuard(60_000);
    let runs = 0;
    const call = () =>
      new Promise<{ text: string; isError: boolean }>((resolve) =>
        setTimeout(() => resolve({ text: `ok ${++runs}`, isError: false }), 10),
      );
    const [a, b] = await Promise.all([guard.run("k", 0, call), guard.run("k", 1, call)]);
    expect(runs).toBe(1);
    expect(a.repeated).toBe(false);
    expect(b.repeated).toBe(true);
  });
  test("отказ не запоминается", async () => {
    const guard = new RepeatGuard(60_000);
    let runs = 0;
    const call = async () => ({ text: "нет", isError: ++runs === 1 });
    await guard.run("k", 0, call);
    const again = await guard.run("k", 10, call);
    expect(runs).toBe(2);
    expect(again.repeated).toBe(false);
  });
});

describe("память со сроком", () => {
  test("в пределах срока — одно чтение, сбой не запоминается", async () => {
    const cache = new TtlCache<number>(1000);
    let loads = 0;
    const load = async () => ++loads;
    expect(await cache.get("a", 0, load)).toBe(1);
    expect(await cache.get("a", 500, load)).toBe(1);
    expect(await cache.get("a", 1500, load)).toBe(2);
    const bad = cache.get("b", 0, async () => {
      throw new Error("x");
    });
    await expect(bad).rejects.toThrow("x");
    await Promise.resolve();
    expect(await cache.get("b", 1, async () => 7)).toBe(7);
  });
});

describe("момент времени", () => {
  test("только со смещением", () => {
    expect(isMoment("2026-12-25T10:00:00+03:00")).toBe(true);
    expect(isMoment("2026-12-25T10:00Z")).toBe(true);
    expect(isMoment("2026-12-25T07:00:00.000Z")).toBe(true);
    expect(isMoment("2026-12-25T10:00")).toBe(false);
    expect(isMoment("2026-12-25T10:00:00")).toBe(false);
    expect(isMoment("2026-12-25")).toBe(false);
    expect(isMoment("2026-13-45T10:00:00+03:00")).toBe(false);
  });
});
