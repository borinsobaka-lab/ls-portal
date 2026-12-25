import { describe, expect, test as it } from "bun:test";

import { PALETTE } from "@/lib/palette";
import { nextTagColor, taskTagColor } from "./tags";

describe("цвета тегов задач", () => {
  it("незнакомый и пустой ключ — серый", () => {
    expect(taskTagColor(null).key).toBe("gray");
    expect(taskTagColor("nope").key).toBe("gray");
    expect(taskTagColor("red").bg).toBe("#e87a6e");
  });
  it("у каждого цвета палитры — своя плашка", () => {
    for (const c of PALETTE) expect(taskTagColor(c.key)).toMatchObject({ key: c.key, bg: c.hex });
  });
  it("новый тег — цвет по кругу без серого", () => {
    expect(nextTagColor(0)).toBe("green");
    expect(nextTagColor(9)).toBe("green");
    expect(nextTagColor(8)).toBe("pink");
  });
});
