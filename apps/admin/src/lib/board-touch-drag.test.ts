import { describe, expect, test } from "bun:test";
import { EDGE_PX, EDGE_SPEED, distance, edgeSpeed } from "./board-touch-drag";

describe("edgeSpeed — прокрутка доски у края", () => {
  test("в середине — стоим", () => {
    expect(edgeSpeed(200, 0, 400)).toBe(0);
  });

  test("у левого / верхнего края — назад, у самого края — полная скорость", () => {
    expect(edgeSpeed(0, 0, 400)).toBe(-EDGE_SPEED);
    expect(edgeSpeed(EDGE_PX / 2, 0, 400)).toBeLessThan(0);
    expect(edgeSpeed(EDGE_PX / 2, 0, 400)).toBeGreaterThan(-EDGE_SPEED);
  });

  test("у правого / нижнего края — вперёд, за краем — не быстрее предела", () => {
    expect(edgeSpeed(400, 0, 400)).toBe(EDGE_SPEED);
    expect(edgeSpeed(900, 0, 400)).toBe(EDGE_SPEED);
  });

  test("своя зона снизу (над нижней панелью телефона)", () => {
    expect(edgeSpeed(300, 0, 400, EDGE_PX, 150)).toBeGreaterThan(0);
    expect(edgeSpeed(300, 0, 400)).toBe(0);
  });

  test("слишком узкая область — не прокручиваем", () => {
    expect(edgeSpeed(10, 0, EDGE_PX)).toBe(0);
  });
});

test("distance", () => {
  expect(distance(0, 0, 3, 4)).toBe(5);
});
