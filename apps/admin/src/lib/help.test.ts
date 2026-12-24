import { describe, expect, test } from "bun:test";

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
