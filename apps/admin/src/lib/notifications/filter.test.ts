import { describe, expect, test } from "bun:test";

import {
  normalizeNotifKindFilter,
  notifKindFilterGroups,
  notifKindFilterLabel,
  notifKindsParam,
} from "./filter";
import { NOTIF_KINDS } from "./kinds";

describe("фильтр «Уведомлений» по видам", () => {
  const groups = notifKindFilterGroups();

  test("разделы — по первой части ключа, подписи — как в настройках, без служебных", () => {
    const tasks = groups.find((g) => g.value === "task");
    expect(tasks?.label).toBe("Задачи");
    expect(tasks?.kinds.some((k) => k.value === "task.overdue")).toBe(true);
    expect(groups.find((g) => g.value === "cal")?.label).toBe("Календарь");
    expect(groups.some((g) => g.value === "test")).toBe(false);
  });

  test("у каждого раздела один префикс ключей (иначе фильтр раздела потеряет виды)", () => {
    for (const g of groups) for (const k of g.kinds) expect(k.value.split(".")[0]).toBe(g.value);
    const shown = NOTIF_KINDS.filter((k) => !k.hidden).length;
    expect(groups.reduce((n, g) => n + g.kinds.length, 0)).toBe(shown);
  });

  test("неизвестное значение — все; параметр базы и подпись", () => {
    expect(normalizeNotifKindFilter("task.gone")).toBe("");
    expect(normalizeNotifKindFilter("task")).toBe("task");
    expect(normalizeNotifKindFilter("cal.remind")).toBe("cal.remind");
    expect(notifKindsParam("")).toBeNull();
    expect(notifKindsParam("task")).toEqual(["task"]);
    expect(notifKindFilterLabel("")).toBe("Все виды");
    expect(notifKindFilterLabel("task")).toBe("Задачи");
    expect(notifKindFilterLabel("task.overdue")).toBe("Задачи: Задача просрочена");
  });
});
