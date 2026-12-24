import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { helpSectionOf, helpTopicFor } from "./help";

describe("справка по разделам", () => {
  test("у каких страниц она есть", () => {
    expect(helpSectionOf("/tasks/plan")).toBe("tasks");
    expect(helpSectionOf("/calendar")).toBe("calendar");
    expect(helpSectionOf("/kb/b1/n1")).toBe("kb");
    expect(helpSectionOf("/academy/courses")).toBe("academy");
    expect(helpSectionOf("/company/structure")).toBe("company");
    expect(helpSectionOf("/notifications/settings")).toBe("notifications");
    expect(helpSectionOf("/access/roles")).toBe("manage");
    expect(helpSectionOf("/kb-bases")).toBe("manage");
  });

  test("нет — у чатов, разработки, клуба, приложения и аналитики", () => {
    for (const path of ["/chats", "/dev/board", "/schedule", "/news", "/analytics", "/studios"])
      expect(helpSectionOf(path)).toBeNull();
  });

  test("открывается тема текущей страницы", () => {
    const topics = [
      { id: "start", pages: ["/kb"] },
      { id: "read", pages: ["/kb/:/:"] },
      { id: "analytics", pages: ["/kb/:/analytics"] },
      { id: "faq" },
    ];
    expect(helpTopicFor(topics, "/kb")?.id).toBe("start");
    expect(helpTopicFor(topics, "/kb/b1")?.id).toBe("start");
    expect(helpTopicFor(topics, "/kb/b1/n1")?.id).toBe("read");
    // Точный адрес важнее «любого куска», даже если тема стоит ниже.
    expect(helpTopicFor(topics, "/kb/b1/analytics")?.id).toBe("analytics");
    expect(helpTopicFor(topics, "/other")?.id).toBe("start");
    expect(helpTopicFor([], "/kb")).toBeUndefined();
  });
});

/**
 * Голубых плашек-подсказок на страницах не делаем (решение владельца
 * 2026-12-24): как устроен раздел — в «Справке». Новых файлов в этот список не
 * добавлять: пояснение — в components/help/content/. Появится у раздела
 * «Справка» — перенести туда и убрать отсюда.
 */
const HELP_NOTES_LEFT = [
  // Описание шаблона, его пишет автор шаблона, — не подсказка о разделе.
  "components/tasks/template-start.tsx",
  // Разделы, у которых кнопки «Справка» пока нет.
  "components/scripts/settings/call-stats.tsx",
  "routes/_authenticated/admin-shifts.tsx",
  "routes/_authenticated/app-about.tsx",
  "routes/_authenticated/app-settings.tsx",
  "routes/_authenticated/dev/board.tsx",
  "routes/_authenticated/nps.tsx",
  "routes/_authenticated/pay-rates.tsx",
  "routes/_authenticated/payroll.tsx",
  "routes/_authenticated/push-triggers.tsx",
];

test("голубых плашек-подсказок на страницах нет", () => {
  const src = join(import.meta.dir, "..");
  const found = readdirSync(src, { recursive: true, encoding: "utf8" })
    .map((f) => f.replaceAll("\\", "/"))
    .filter(
      (f) => f.endsWith(".tsx") && !/^(components|routes\/_authenticated)\/analytics\//.test(f),
    )
    .filter((f) => /<InfoNote\b[^>]*\bvariant="help"/.test(readFileSync(join(src, f), "utf8")))
    .sort();
  expect(found).toEqual([...HELP_NOTES_LEFT].sort());
});
