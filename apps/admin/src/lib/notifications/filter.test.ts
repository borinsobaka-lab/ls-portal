import { describe, expect, test } from "bun:test";

import { normalizeNotifFilter, notifKindsParam, notifSectionFilters } from "./filter";
import { NOTIF_KINDS } from "./kinds";

describe("фильтр «Уведомлений» по разделам", () => {
  test("пять разделов, без отдельных видов и служебных", () => {
    expect(notifSectionFilters().map((s) => s.label)).toEqual([
      "Чаты",
      "Задачи",
      "Календарь",
      "Аналитика",
      "Компания",
    ]);
  });

  test("у раздела один префикс ключей (иначе фильтр потеряет виды)", () => {
    const sections = notifSectionFilters();
    for (const k of NOTIF_KINDS.filter((x) => !x.hidden))
      expect(sections.find((s) => s.value === k.key.split(".")[0])?.label).toBe(k.group);
  });

  test("запомненный вид — его раздел, незнакомое — все; параметр базы", () => {
    expect(normalizeNotifFilter("task")).toBe("task");
    expect(normalizeNotifFilter("task.overdue")).toBe("task");
    expect(normalizeNotifFilter("gone")).toBe("");
    expect(normalizeNotifFilter("")).toBe("");
    expect(notifKindsParam("")).toBeNull();
    expect(notifKindsParam("task")).toEqual(["task"]);
  });
});
