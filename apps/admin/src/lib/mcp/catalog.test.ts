import { describe, expect, test } from "bun:test";

import {
  findInCatalog,
  isMetaTool,
  META_DESCRIPTORS,
  parseFindArgs,
  type CatalogItem,
} from "./catalog";

const tool = (
  name: string,
  title: string,
  description: string,
  write = false,
  destructive = false,
) => ({
  name,
  title,
  description,
  inputSchema: { type: "object", properties: {} },
  annotations: {
    title,
    readOnlyHint: !write,
    destructiveHint: destructive,
    idempotentHint: !write,
    openWorldHint: false,
  },
});

const items: CatalogItem[] = [
  {
    section: "core",
    tool: tool("portal_me", "Кто я на портале", "Сотрудник, от имени которого работает агент"),
  },
  {
    section: "tasks",
    tool: tool("tasks_list", "Список задач", "Задачи сотрудника: мои, поставленные мной"),
  },
  {
    section: "tasks",
    tool: tool("tasks_create", "Поставить задачу", "Ставит задачу исполнителю", true),
  },
  {
    section: "tasks",
    tool: tool("tasks_delete", "Удалить задачу", "Удаляет задачу насовсем", true, true),
  },
  { section: "chats", tool: tool("chats_history", "Переписка чата", "Сообщения чата по порядку") },
];

describe("инструменты по запросу", () => {
  test("служебные инструменты: поиск только читает, запуск — действие", () => {
    expect(META_DESCRIPTORS.map((d) => d.name)).toEqual(["portal_tools_find", "portal_tool_run"]);
    expect(META_DESCRIPTORS[0].annotations.readOnlyHint).toBe(true);
    expect(META_DESCRIPTORS[1].annotations.readOnlyHint).toBe(false);
    expect(isMetaTool("portal_tool_run")).toBe(true);
    expect(isMetaTool("tasks_list")).toBe(false);
  });

  test("без параметров — обзор по разделам без схем", () => {
    const r = findInCatalog(items, {}) as {
      total: number;
      sections: { section: string; tools: string[] }[];
    };
    expect(r.total).toBe(5);
    expect(r.sections.map((s) => s.section)).toEqual(["core", "tasks", "chats"]);
    expect(r.sections[1].tools).toContain("tasks_delete — Удалить задачу (удаление)");
  });

  test("поиск по словам: падежи, порядок — название важнее описания", () => {
    const r = findInCatalog(items, { query: "поставить задачу" }) as {
      tools: { name: string; kind: string }[];
    };
    expect(r.tools[0]).toMatchObject({ name: "tasks_create", kind: "действие" });
    const chats = findInCatalog(items, { query: "переписку чатов" }) as {
      tools: { name: string }[];
    };
    expect(chats.tools.map((t) => t.name)).toEqual(["chats_history"]);
    const none = findInCatalog(items, { query: "зарплата" }) as { tools: unknown[]; note: string };
    expect(none.tools).toEqual([]);
    expect(none.note).toContain("Ничего не нашлось");
  });

  test("раздел и точные имена", () => {
    const r = findInCatalog(items, { section: "tasks" }) as { tools: { name: string }[] };
    expect(r.tools.map((t) => t.name)).toEqual(["tasks_list", "tasks_create", "tasks_delete"]);
    const named = findInCatalog(items, { names: ["chats_history", "manage_role_delete"] }) as {
      tools: { name: string; arguments: unknown }[];
      not_available: string[];
    };
    expect(named.tools[0].name).toBe("chats_history");
    expect(named.tools[0].arguments).toEqual({ type: "object", properties: {} });
    expect(named.not_available).toEqual(["manage_role_delete"]);
  });

  test("параметры поиска проверяются", () => {
    expect(parseFindArgs({ section: "salary" })).toContain("section");
    expect(parseFindArgs({ foo: 1 })).toContain("Неизвестный параметр");
    expect(parseFindArgs({ names: "tasks_list" })).toContain("names");
    expect(parseFindArgs({ query: "задачи", section: "tasks" })).toEqual({
      query: "задачи",
      section: "tasks",
    });
  });
});
