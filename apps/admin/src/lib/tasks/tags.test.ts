import { describe, expect, test as it } from "bun:test";

import { nextTagColor, taskTagColor, TASK_TAG_COLORS } from "./tags";

describe("цвета тегов задач", () => {
  it("незнакомый и пустой ключ — серый", () => {
    expect(taskTagColor(null).key).toBe("gray");
    expect(taskTagColor("nope").key).toBe("gray");
    expect(taskTagColor("red").bg).toBe("#f87168");
  });
  it("ключи — те, что принимает база", () => {
    expect(TASK_TAG_COLORS.map((c) => c.key).sort()).toEqual([
      "blue",
      "gray",
      "green",
      "orange",
      "pink",
      "purple",
      "red",
      "teal",
      "yellow",
    ]);
  });
  it("новый тег — цвет по кругу без серого", () => {
    expect(nextTagColor(0)).toBe("green");
    expect(nextTagColor(8)).toBe("green");
    expect(nextTagColor(7)).toBe("pink");
  });
});
