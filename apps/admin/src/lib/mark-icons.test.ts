import { describe, expect, test } from "bun:test";

import { MARK_ICON_SET } from "@/components/mark-icons-set";
import { MARK_ICONS, markIconKey, searchMarkIcons } from "@/lib/mark-icons";

describe("иконки папок и проектов", () => {
  test("ключи разные, проходят проверку базы, у каждого есть рисунок", () => {
    const keys = MARK_ICONS.map((i) => i.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.filter((k) => !/^[a-z0-9-]{1,32}$/.test(k))).toEqual([]);
    expect(Object.keys(MARK_ICON_SET).sort()).toEqual([...keys].sort());
  });

  test("пустой и незнакомый ключ — папка", () => {
    expect([markIconKey(null), markIconKey("нет"), markIconKey("rocket")]).toEqual([
      "folder",
      "folder",
      "rocket",
    ]);
  });

  test("поиск по словам подписи, «ё» = «е»", () => {
    expect(searchMarkIcons("отчет").map((i) => i.key)).toEqual(["bill"]);
    expect(searchMarkIcons("  ").length).toBe(MARK_ICONS.length);
    expect(searchMarkIcons("ййй")).toEqual([]);
  });
});
