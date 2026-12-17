import { describe, expect, test } from "bun:test";

import type { AdminAccess } from "./admin-access";
import { hasStudioPerms, roleSummary, scopeText } from "./access/logic";
import { clubsOpen, isHiddenPermission } from "./launch";
import {
  ADMIN_SECTIONS,
  canOpenPath,
  firstAllowedUrl,
  MANAGE_GROUPS,
  SECTIONS,
} from "./nav-sections";

/** Суперадминистратор: в прежней модели ему открыто всё. */
const admin: AdminAccess = {
  rights: ["portal.admin", "users.manage", "roles.manage", "structure.manage", "audit.view"],
  kbAdmin: true,
  manageAll: true,
  manageStudioIds: [],
  studios: { s1: { owner: true, sections: null } },
  rail: null,
  kb: {},
  academy: {
    is_admin: true,
    can_create: true,
    can_review: true,
    my_courses: 1,
    my_open: 0,
    to_review: 0,
    new_completions: 0,
  },
  analytics: {
    visible: true,
    admin: true,
    reports: [],
    partnerCities: null,
    targetologist: null,
    inbox: true,
  },
};

describe("разделы клубов — в разработке, по праву preview.club (lib/launch.ts)", () => {
  test("клубы открыты только с правом preview.club", () => {
    expect(clubsOpen(admin)).toBe(false);
    expect(clubsOpen({ ...admin, rights: [...admin.rights, "preview.club"] })).toBe(true);
    expect(clubsOpen(null)).toBe(false);
  });

  test("в рейке нет «Дашборда» и «Скриптов LS»", () => {
    const keys = SECTIONS.map((s) => s.key);
    expect(keys).not.toContain("dashboard");
    expect(keys).not.toContain("scripts");
    expect(keys).toContain("club");
    expect(keys).toContain("app");
    expect(ADMIN_SECTIONS.map((s) => s.key)).toEqual(["notifications", "manage"]);
  });

  test("в Управлении нет переноса из 1С; «Клубы» и «Экспорт» — по праву preview.club", () => {
    const urls = MANAGE_GROUPS.flatMap((g) => g.items.map((i) => i.url));
    expect(urls).not.toContain("/import-1c");
    expect(urls).toContain("/studios");
    expect(urls).toContain("/access/structure");
    expect(MANAGE_GROUPS.map((g) => g.label)).toEqual([
      "Знания",
      "Пользователи и роли",
      "Клубы",
      "Портал",
      "Экспорт",
    ]);
    expect(canOpenPath(admin, "s1", "/studios")).toBe(false);
    const focus: AdminAccess = { ...admin, rights: [...admin.rights, "preview.club"] };
    expect(canOpenPath(focus, "s1", "/studios")).toBe(true);
    expect(canOpenPath(focus, "s1", "/export")).toBe(true);
  });

  test("«Разработка» — по праву preview.dev, «Скорость» — суперадминистратору", () => {
    const manager: AdminAccess = { ...admin, rights: ["users.manage", "roles.manage"] };
    expect(canOpenPath(manager, "s1", "/dev")).toBe(false);
    expect(canOpenPath(manager, "s1", "/bug-reports")).toBe(false);
    const focus: AdminAccess = { ...admin, rights: ["preview.dev"] };
    expect(canOpenPath(focus, "s1", "/dev")).toBe(true);
    expect(canOpenPath(admin, "s1", "/portal-speed")).toBe(true);
    expect(canOpenPath(manager, "s1", "/portal-speed")).toBe(false);
  });

  test("без preview.club страницы клубов закрыты даже суперадминистратору", () => {
    for (const path of [
      "/dashboard",
      "/dashboard/sales",
      "/schedule",
      "/clients",
      "/trainers",
      "/payroll",
      "/news",
      "/push-triggers",
      "/app-settings",
      "/scripts",
      "/scripts/settings",
      "/import-1c",
      "/studios",
      "/export",
    ])
      expect(canOpenPath(admin, "s1", path)).toBe(false);
    const focus: AdminAccess = { ...admin, rights: [...admin.rights, "preview.club"] };
    for (const path of [
      "/schedule",
      "/clients",
      "/trainers",
      "/payroll",
      "/news",
      "/push-triggers",
    ])
      expect(canOpenPath(focus, "s1", path)).toBe(true);
    for (const path of ["/dashboard", "/scripts", "/import-1c"])
      expect(canOpenPath(focus, "s1", path)).toBe(false);
    for (const path of [
      "/kb",
      "/academy",
      "/analytics",
      "/access",
      "/access/roles",
      "/kb-bases",
      "/access/structure",
      "/portal-speed",
    ])
      expect(canOpenPath(admin, "s1", path)).toBe(true);
  });

  test("первая страница — база знаний", () => expect(firstAllowedUrl(admin, "s1")).toBe("/kb"));

  test("в ролях скрыты только права «Скриптов LS» и дашборда", () => {
    for (const key of ["scripts", "club.dashboard"]) expect(isHiddenPermission(key)).toBe(true);
    for (const key of [
      "studio.tier",
      "club.all",
      "club.schedule",
      "staff.directory",
      "app.content",
      "kb.base",
      "academy.admin",
      "an.admin",
      "an.onec.mycity",
      "studios.create",
      "users.manage",
      "portal.admin",
    ])
      expect(isHiddenPermission(key)).toBe(false);
  });

  test("клубы в назначении — по правам клуба; права «Скриптов LS» не упоминаются", () => {
    const def = (key: string, scope: "studio" | "network") => ({
      key,
      block: "sections" as const,
      label: key === "users.manage" ? "Управляет пользователями" : key,
      hint: null,
      scope,
      levels: ["on"],
      target: null,
      sort_order: 0,
    });
    const catalog = [
      def("studio.tier", "studio"),
      def("club.all", "studio"),
      def("users.manage", "studio"),
      def("scripts", "network"),
    ];
    const tierOnly = [
      { perm_key: "studio.tier", target_id: null, level: "owner" },
      { perm_key: "club.all", target_id: null, level: "on" },
    ];
    expect(hasStudioPerms(tierOnly, catalog)).toBe(true);
    const scriptsOnly = [{ perm_key: "scripts", target_id: null, level: "edit" }];
    expect(hasStudioPerms(scriptsOnly, catalog)).toBe(false);
    expect(roleSummary(scriptsOnly, catalog)).toEqual([]);
    const names = { studio: new Map([["s1", "Тверская"]]), brand: new Map() };
    expect(scopeText({ scope_type: "studios", scope_ids: ["s1"] }, names)).toBe("Тверская");
    expect(scopeText({ scope_type: "owned", scope_ids: [] }, names)).toBe("Клубы собственника");
  });
});
