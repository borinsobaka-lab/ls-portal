import { describe, expect, test } from "bun:test";

import { moveItem, sortShift, sortTarget } from "./press-sort";

// Четыре строки по 36 px через 4 px.
const spans = [0, 40, 80, 120].map((start) => ({ start, size: 36 }));

describe("перестановка строк", () => {
  test("место — когда край прошёл середину соседа", () => {
    expect(sortTarget(spans, 0, 10)).toBe(0);
    expect(sortTarget(spans, 0, 25)).toBe(1);
    expect(sortTarget(spans, 0, 500)).toBe(3);
    expect(sortTarget(spans, 3, -25)).toBe(2);
    expect(sortTarget(spans, 3, -500)).toBe(0);
    expect(sortTarget(spans, 9, 50)).toBe(9);
  });

  test("соседи расступаются на высоту строки с промежутком", () => {
    expect([0, 1, 2, 3].map((i) => sortShift(spans, 0, 2, i))).toEqual([0, -40, -40, 0]);
    expect([0, 1, 2, 3].map((i) => sortShift(spans, 3, 1, i))).toEqual([0, 40, 40, 0]);
    expect(sortShift(spans, 1, 1, 2)).toBe(0);
  });

  test("moveItem не меняет исходный список", () => {
    const list = ["a", "b", "c"];
    expect(moveItem(list, 0, 2)).toEqual(["b", "c", "a"]);
    expect(moveItem(list, 2, 0)).toEqual(["c", "a", "b"]);
    expect(list).toEqual(["a", "b", "c"]);
  });
});
