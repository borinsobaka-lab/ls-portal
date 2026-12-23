import { describe, expect, test } from "bun:test";

import { isOwnEcho, markOwnRefresh } from "./data";

describe("эхо своей записи в событии задачи", () => {
  const me = "11111111-1111-1111-1111-111111111111";
  const other = "22222222-2222-2222-2222-222222222222";

  test("своё событие сразу после своей записи — пропускаем", () => {
    markOwnRefresh(1_000);
    expect(isOwnEcho(me, me, 1_200)).toBe(true);
    expect(isOwnEcho(me, me, 3_900)).toBe(true);
  });

  test("чужое событие, событие сервера и старого сервера — обрабатываем", () => {
    markOwnRefresh(1_000);
    expect(isOwnEcho(other, me, 1_200)).toBe(false);
    expect(isOwnEcho(null, me, 1_200)).toBe(false);
    expect(isOwnEcho(undefined, me, 1_200)).toBe(false);
    expect(isOwnEcho(me, null, 1_200)).toBe(false);
  });

  test("своё действие с другого устройства (здесь записи не было) — обрабатываем", () => {
    markOwnRefresh(1_000);
    expect(isOwnEcho(me, me, 4_100)).toBe(false);
    markOwnRefresh(0);
    expect(isOwnEcho(me, me, 1_200)).toBe(false);
  });
});
