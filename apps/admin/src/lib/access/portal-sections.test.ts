import { describe, expect, test } from "bun:test";

import { anMeFromRights, portalSections } from "./portal-sections";

const bases = new Map([
  ["b1", "Lady Stretch"],
  ["b2", "Lady Jump"],
]);

describe("portalSections", () => {
  test("без входа в портал — ничего", () => {
    expect(portalSections({ portal: false, rights: ["portal.admin"] }, bases)).toEqual([]);
  });

  test("суперадминистратор — все разделы целиком, все базы", () => {
    const s = portalSections(
      {
        portal: true,
        rights: [
          "portal.admin",
          "preview.chats",
          "preview.tasks",
          "preview.calendar",
          "preview.club",
          "users.manage",
          "roles.manage",
          "structure.manage",
          "audit.view",
        ],
        rails: null,
        studios: { s1: { tier: "owner", sections: null } },
      },
      bases,
    );
    const keys = s.map((x) => x.key);
    expect(keys).toContain("chats");
    expect(keys).toContain("analytics");
    expect(keys).toContain("manage");
    expect(s.find((x) => x.key === "analytics")?.items).toBeNull();
    expect(s.find((x) => x.key === "manage")?.items).toBeNull();
    expect(s.find((x) => x.key === "kb")?.items?.map((i) => i.title)).toEqual([
      "Lady Jump",
      "Lady Stretch",
    ]);
  });

  test("сотрудник: база на просмотр, без тестовых разделов и управления", () => {
    const s = portalSections({ portal: true, rights: [], kb: { b1: "view" } }, bases);
    const keys = s.map((x) => x.key);
    expect(keys).not.toContain("chats");
    expect(keys).not.toContain("manage");
    expect(keys).not.toContain("analytics");
    expect(keys).toContain("company");
    expect(s.find((x) => x.key === "kb")?.items).toEqual([
      { title: "Lady Stretch", note: "просмотр" },
    ]);
  });

  test("аналитика — только выданные отчёты, с группой меню", () => {
    const s = portalSections({ portal: true, rights: ["an.onec.revenue"] }, bases);
    const an = s.find((x) => x.key === "analytics");
    expect(an?.items).toEqual([{ title: "Выручка", group: "1С · Lady Stretch" }]);
  });

  test("Академия: проверяющему — «Проверка»", () => {
    const s = portalSections(
      { portal: true, rights: [], academy: { create: false, review: true } },
      bases,
    );
    const titles = s.find((x) => x.key === "academy")?.items?.map((i) => i.title);
    expect(titles).toContain("Проверка");
    expect(titles).not.toContain("Настройки");
  });
});

describe("anMeFromRights", () => {
  test("таргетолог — реестр и маркетинг всегда", () => {
    expect(anMeFromRights(["an.targetologist"]).reports.sort()).toEqual(
      ["mkt.lj", "mkt.ls", "vk.register"].sort(),
    );
  });
  test("партнёр — «Мой город» и из выданного только разрешённое", () => {
    const me = anMeFromRights(["an.partner", "an.onec.revenue", "an.reviews"]);
    expect(me.reports.sort()).toEqual(["onec.mycity", "reviews"]);
  });
});
