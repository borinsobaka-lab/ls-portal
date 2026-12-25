import { describe, expect, test } from "bun:test";

import type { AdminAccess } from "./admin-access";
import {
  MANAGE_GROUPS,
  SECTIONS,
  canOpenPath,
  firstAllowedUrl,
  firstAllowedUrl,
  isKbToolPath,
  isPreviewSection,
  railSectionKey,
} from "./nav-sections";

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

describe("«ИИ-агенты»", () => {
  const url = "/agent-connections";
  test("в «Управлении» → «Портал», в том числе по прежнему адресу", () => {
    expect(MANAGE_GROUPS.flatMap((g) => g.items.map((i) => i.url))).toContain(url);
    expect(railSectionKey(url)).toBe("manage");
    expect(railSectionKey("/agents")).toBe("manage");
  });
  test("открыты тем, кому можно подключать агентов", () => {
    expect(canOpenPath(person([]), null, url)).toBe(false);
    expect(canOpenPath(person(["mcp.use"]), null, url)).toBe(true);
    expect(canOpenPath(person(["portal.admin"]), null, url)).toBe(true);
    expect(canOpenPath({ ...person([]), agents: true }, null, url)).toBe(true);
  });
  test("закрытая страница на них не уводит", () => {
    expect(firstAllowedUrl({ ...person([]), agents: true }, null)).not.toBe(url);
  });
});

describe("«Разработка»", () => {
  test("первая в рейке, оранжевая, без гаечного ключа", () => {
    expect(SECTIONS[0].key).toBe("dev");
    expect(SECTIONS[0].iconClass).toContain("orange");
    expect(isPreviewSection("dev")).toBe(false);
  });
  test("открыта по праву preview.dev, прежний адрес — её страница", () => {
    expect(canOpenPath(person([]), null, "/dev")).toBe(false);
    expect(canOpenPath(person(["preview.dev"]), null, "/dev")).toBe(true);
    expect(canOpenPath(person(["preview.dev"]), null, "/dev/board")).toBe(true);
    expect(canOpenPath(person([]), null, "/dev/board")).toBe(false);
    expect(railSectionKey("/bug-reports")).toBe("dev");
  });
  test("«Сообщений об ошибках» в «Управлении» больше нет", () => {
    const urls = MANAGE_GROUPS.flatMap((g) => g.items.map((i) => i.url));
    expect(urls).not.toContain("/bug-reports");
  });
});
