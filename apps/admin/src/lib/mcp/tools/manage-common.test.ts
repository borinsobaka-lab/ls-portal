import { describe, expect, test } from "bun:test";

import {
  answerSize,
  fitRows,
  PAGE_CHARS,
  pageInfo,
  selfLockedFields,
} from "./manage-common.server";

describe("«Управление»: размер страницы ответа", () => {
  const row = (i: number, size: number) => ({ id: i, text: "я".repeat(size), empty: null });

  test("короткие строки проходят все, пустые поля в размер не входят", () => {
    const items = Array.from({ length: 100 }, (_, i) => row(i, 100));
    expect(fitRows(items)).toHaveLength(100);
    expect(answerSize(row(1, 3))).toBe(JSON.stringify({ id: 1, text: "яяя" }).length);
  });

  test("длинная страница режется по бюджету, хотя бы одна строка остаётся", () => {
    const items = Array.from({ length: 100 }, (_, i) => row(i, 1000));
    const page = fitRows(items);
    expect(page.length).toBeGreaterThan(40);
    expect(page.length).toBeLessThan(50);
    expect(answerSize(page)).toBeLessThanOrEqual(PAGE_CHARS);
    expect(page[0]).toBe(items[0]);
    expect(fitRows([row(0, PAGE_CHARS * 2), row(1, 10)])).toHaveLength(1);
    expect(fitRows([])).toEqual([]);
  });

  test("признак продолжения считается от показанных строк и идёт перед списком", () => {
    expect(pageInfo(120, 0, 46)).toEqual({ total: 120, has_more: true, next_offset: 46 });
    expect(pageInfo(46, 0, 46)).toEqual({ total: 46, has_more: undefined, next_offset: undefined });
    const answer = { ...pageInfo(120, 50, 50), users: [] };
    expect(Object.keys(answer)).toEqual(["total", "has_more", "next_offset", "users"]);
  });
});

describe("«Управление»: правка своих данных", () => {
  test("тип, должность и «Доступ до» у себя не меняются", () => {
    expect(selfLockedFields({ note: "x", position_id: "", user_type: "hq" })).toEqual([
      "user_type",
      "position_id",
    ]);
    expect(selfLockedFields({ phone: "+7", last_name: "А", first_name: "Б" })).toEqual([]);
  });
});
