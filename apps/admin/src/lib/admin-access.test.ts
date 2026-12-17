import { describe, expect, test } from "bun:test";

import {
  canOpenClubSection,
  canOpenRail,
  dashboardStudioIds,
  sectionStudioIds,
  type AdminAccess,
} from "./admin-access";
import { canOpenPath, firstAllowedUrl, railSectionKey } from "./nav-sections";

const A = "studio-a";
const B = "studio-b";

/**
 * Без сетевых прав (новая модель: разделы рейки и клуба — из ролей), кроме
 * тестового доступа к разделам клубов (lib/launch.ts).
 */
const NETWORK = {
  rights: ["preview.club" as const],
  kbAdmin: false,
  manageAll: false,
  manageStudioIds: [],
};

/** Сотрудник, заведённый до настройки разделов: строк прав нет. */
const legacy: AdminAccess = {
  ...NETWORK,
  rail: null,
  studios: { [A]: { owner: false, sections: null } },
};

const limited: AdminAccess = {
  ...NETWORK,
  rail: ["club", "app"],
  studios: {
    [A]: { owner: false, sections: ["schedule", "clients"] },
    [B]: { owner: false, sections: ["cash"] },
  },
};

/** Суперадминистратор: все сетевые права, рейка — вся (строки нет). */
const owner: AdminAccess = {
  rights: [
    "portal.admin",
    "preview.club",
    "users.manage",
    "roles.manage",
    "structure.manage",
    "studios.create",
    "audit.view",
    "kb.admin",
    "academy.admin",
  ],
  kbAdmin: true,
  manageAll: true,
  manageStudioIds: [A],
  rail: null,
  studios: { [A]: { owner: true, sections: ["cash"] } },
};

/** Партнёр — владелец клуба: всё в своём клубе, но не администратор сети. */
const partner: AdminAccess = {
  ...NETWORK,
  rights: ["users.manage", "preview.club"],
  manageStudioIds: [A],
  rail: ["club", "app"],
  studios: { [A]: { owner: true, sections: null } },
};

describe("права в админке", () => {
  test("без строк прав открыто всё, кроме «Пользователей и ролей»", () => {
    expect(canOpenRail(legacy, "staff")).toBe(true);
    expect(canOpenPath(legacy, A, "/schedule")).toBe(true);
    expect(canOpenPath(legacy, A, "/trainers")).toBe(true);
    expect(canOpenPath(legacy, A, "/access")).toBe(false);
    expect(canOpenPath(legacy, A, "/kb-bases")).toBe(false);
  });

  test("разделы рейки и клуба — по отметкам, по каждой студии", () => {
    expect(canOpenPath(limited, A, "/schedule")).toBe(true);
    expect(canOpenPath(limited, A, "/dashboard")).toBe(false);
    expect(canOpenPath(limited, B, "/schedule")).toBe(false);
    expect(canOpenPath(limited, B, "/cash")).toBe(true);
    expect(canOpenPath(limited, A, "/trainers")).toBe(false);
    expect(canOpenPath(limited, A, "/pay-rates")).toBe(false);
    expect(canOpenPath(limited, A, "/news")).toBe(true);
    expect(canOpenPath(limited, A, "/push-triggers")).toBe(true);
    // Студия без доступа — ни одного раздела клуба.
    expect(canOpenClubSection(limited, "other", "schedule")).toBe(false);
  });

  test("номенклатуры — раздел прав memberships", () => {
    const memberships: AdminAccess = {
      ...limited,
      studios: { [A]: { owner: false, sections: ["memberships"] } },
    };
    expect(canOpenPath(memberships, A, "/packages")).toBe(true);
    expect(canOpenPath(limited, A, "/packages")).toBe(false);
  });

  test("первая доступная страница", () => {
    expect(firstAllowedUrl(limited, A)).toBe("/schedule");
    expect(firstAllowedUrl(limited, B)).toBe("/cash");
    expect(firstAllowedUrl({ ...limited, rail: ["app"] }, A)).toBe("/news");
  });

  test("«Сотрудники» — в меню клуба, право — раздел рейки, от клуба не зависит", () => {
    for (const path of ["/trainers", "/payroll", "/admin-shifts", "/pay-rates"])
      expect(railSectionKey(path)).toBe("club");
    const staff: AdminAccess = { ...limited, rail: ["staff"] };
    expect(canOpenPath(staff, A, "/payroll")).toBe(true);
    expect(canOpenPath(staff, B, "/admin-shifts")).toBe(true);
    expect(canOpenPath(staff, A, "/schedule")).toBe(false);
    expect(firstAllowedUrl(staff, A)).toBe("/trainers");
    expect(canOpenPath(limited, A, "/payroll")).toBe(false);
  });

  test("«Дашборда», «Скриптов LS» и импорта из 1С на портале нет (lib/launch.ts)", () => {
    for (const path of [
      "/dashboard",
      "/dashboard/sales",
      "/scripts",
      "/scripts/settings",
      "/import-1c",
    ])
      expect(canOpenPath(owner, A, path)).toBe(false);
  });

  test("без права preview.club разделы клуба и приложения закрыты", () => {
    const noPreview: AdminAccess = { ...owner, rights: ["portal.admin", "users.manage"] };
    for (const path of ["/schedule", "/trainers", "/news", "/studios", "/export"])
      expect(canOpenPath(noPreview, A, path)).toBe(false);
    expect(canOpenPath(noPreview, A, "/access")).toBe(true);
  });

  test("суперадминистратору открыто всё, включая «Пользователей и роли»", () => {
    expect(canOpenPath(owner, A, "/schedule")).toBe(true);
    expect(canOpenPath(owner, A, "/trainers")).toBe(true);
    expect(canOpenPath(owner, A, "/pay-rates")).toBe(true);
    expect(canOpenPath(owner, A, "/access")).toBe(true);
    expect(canOpenPath(owner, A, "/access/users/x")).toBe(true);
    expect(canOpenPath(owner, A, "/access/roles")).toBe(true);
    expect(canOpenPath(owner, A, "/access/structure")).toBe(true);
    expect(canOpenPath(owner, A, "/access/log")).toBe(true);
    expect(canOpenPath(owner, A, "/kb-bases")).toBe(true);
    expect(canOpenPath(owner, A, "/studios")).toBe(true);
    expect(canOpenPath(owner, A, "/export")).toBe(true);
  });

  test("партнёр — владелец клуба: свой клуб и его люди, но не сеть", () => {
    expect(canOpenPath(partner, A, "/cash")).toBe(true);
    expect(canOpenPath(partner, A, "/access")).toBe(true);
    expect(canOpenPath(partner, A, "/access/roles")).toBe(true);
    expect(canOpenPath(partner, A, "/access/log")).toBe(false);
    expect(canOpenPath(partner, A, "/kb-bases")).toBe(false);
    expect(canOpenPath(partner, A, "/export")).toBe(true);
    expect(canOpenPath(partner, A, "/trainers")).toBe(false);
    expect(canOpenPath(partner, A, "/scripts")).toBe(false);
  });

  test("дашборд над студиями — только студии, где он открыт", () => {
    expect(dashboardStudioIds(legacy)).toEqual([A]);
    expect(dashboardStudioIds(limited)).toEqual([]);
    expect(dashboardStudioIds(owner)).toEqual([A]);
    const mixed: AdminAccess = {
      ...NETWORK,
      rail: ["club"],
      studios: {
        [A]: { owner: false, sections: ["dashboard"] },
        [B]: { owner: false, sections: ["cash"] },
      },
    };
    expect(dashboardStudioIds(mixed)).toEqual([A]);
    // Самой страницы дашборда на портале нет (lib/launch.ts).
    expect(canOpenPath(mixed, B, "/dashboard")).toBe(false);
    expect(firstAllowedUrl(mixed, B)).toBe("/cash");
  });
});

describe("клубы раздела", () => {
  test("только клубы, где раздел открыт", () => {
    expect(sectionStudioIds(limited, "cash")).toEqual([B]);
    expect(sectionStudioIds(limited, "clients")).toEqual([A]);
    expect(sectionStudioIds(limited, "feedback")).toEqual([]);
    expect(sectionStudioIds(legacy, "feedback")).toEqual([A]);
    expect(sectionStudioIds(owner, "nps")).toEqual([A]);
  });
});
