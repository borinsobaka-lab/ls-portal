import { describe, expect, test } from "bun:test";
import { bottomNavKeys, bottomNavTapAction, isTextEntry, moreNavKeys } from "./mobile-nav";

describe("нижняя панель", () => {
  test("фокус-группе — чаты, задачи, календарь, база знаний", () => {
    expect(
      bottomNavKeys([
        "dev",
        "kb",
        "academy",
        "company",
        "calendar",
        "tasks",
        "chats",
        "notifications",
      ]),
    ).toEqual(["chats", "tasks", "calendar", "kb"]);
  });

  test("без тестовых разделов — база знаний, Академия, дальше по порядку", () => {
    expect(bottomNavKeys(["kb", "academy", "company", "notifications", "manage"])).toEqual([
      "kb",
      "academy",
      "company",
      "notifications",
    ]);
    expect(bottomNavKeys(["kb", "analytics", "company", "notifications"])).toEqual([
      "kb",
      "analytics",
      "company",
      "notifications",
    ]);
  });

  test("разделов мало — кнопок меньше, «Управление» и «Разработка» — только в меню", () => {
    expect(bottomNavKeys(["company", "notifications", "manage", "dev"])).toEqual([
      "company",
      "notifications",
    ]);
  });

  test("в меню — остальные в порядке рейки", () => {
    expect(
      moreNavKeys(
        ["dev", "chats", "tasks", "kb", "academy", "notifications", "manage"],
        ["chats", "tasks", "kb", "academy"],
      ),
    ).toEqual(["dev", "notifications", "manage"]);
  });

  test("повторное нажатие — меню раздела", () => {
    expect(bottomNavTapAction("kb", "kb")).toBe("section-menu");
    expect(bottomNavTapAction("chats", "kb")).toBe("navigate");
  });

  test("поле ввода текста", () => {
    expect(isTextEntry({ tagName: "INPUT", type: "text" })).toBe(true);
    expect(isTextEntry({ tagName: "INPUT", type: "search" })).toBe(true);
    expect(isTextEntry({ tagName: "INPUT", type: "checkbox" })).toBe(false);
    expect(isTextEntry({ tagName: "TEXTAREA" })).toBe(true);
    expect(isTextEntry({ tagName: "DIV", isContentEditable: true })).toBe(true);
    expect(isTextEntry({ tagName: "BUTTON" })).toBe(false);
    expect(isTextEntry(null)).toBe(false);
  });
});
