import { describe, expect, test } from "bun:test";

import type { AdminAccess } from "./admin-access";
import { canOpenPath, firstAllowedUrl, isPreviewSection, isKbToolPath } from "./nav-sections";

const BASE = "/kb/0b8f3c2e-1a2b-4c3d-9e8f-001122334455";

describe("isKbToolPath", () => {
  test("служебные страницы базы — на канве", () => {
    expect(isKbToolPath(`${BASE}/analytics`)).toBe(true);
    expect(isKbToolPath(`${BASE}/templates`)).toBe(true);
    expect(isKbToolPath(`${BASE}/trash/`)).toBe(true);
  });
  test("главная базы, папки и статьи — на белом", () => {
    expect(isKbToolPath("/kb")).toBe(false);
    expect(isKbToolPath(BASE)).toBe(false);
    expect(isKbToolPath(`${BASE}/0b8f3c2e-1a2b-4c3d-9e8f-001122334466`)).toBe(false);
  });
});

const person = (rights: AdminAccess["rights"]): AdminAccess => ({
  rights,
  kbAdmin: false,
  manageAll: false,
  manageStudioIds: [],
  rail: [],
  studios: {},
});

describe("разделы в разработке (фокус-группы)", () => {
  test("чаты, задачи и календарь помечены, «Компания» — нет", () => {
    expect(isPreviewSection("chats")).toBe(true);
    expect(isPreviewSection("tasks")).toBe(true);
    expect(isPreviewSection("calendar")).toBe(true);
    expect(isPreviewSection("company")).toBe(false);
  });
  test("без права раздел закрыт, «Компания» и уведомления — открыты", () => {
    const nobody = person([]);
    expect(canOpenPath(nobody, null, "/chats")).toBe(false);
    expect(canOpenPath(nobody, null, "/tasks/123")).toBe(false);
    expect(canOpenPath(nobody, null, "/calendar")).toBe(false);
    expect(canOpenPath(nobody, null, "/company")).toBe(true);
    expect(canOpenPath(nobody, null, "/notifications")).toBe(true);
    expect(firstAllowedUrl(nobody, null)).toBe("/company");
  });
  test("право открывает только свой раздел", () => {
    const tester = person(["preview.tasks"]);
    expect(canOpenPath(tester, null, "/tasks/projects")).toBe(true);
    expect(canOpenPath(tester, null, "/chats")).toBe(false);
    expect(canOpenPath(tester, null, "/calendar")).toBe(false);
  });
});
