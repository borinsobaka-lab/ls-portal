import { describe, expect, test } from "bun:test";

import { isMetaTool, META_DESCRIPTORS } from "./catalog";
import {
  ALL_TOOLS,
  catalogFor,
  findTool,
  listTools,
  toolProblem,
  type ToolScope,
} from "./registry.server";
import { MANAGE_RIGHTS, MCP_SECTIONS } from "./sections";

const everything: ToolScope = {
  sections: [...MCP_SECTIONS],
  canWrite: true,
  rights: [
    "portal.admin",
    "studios.create",
    "preview.tasks",
    "preview.chats",
    "preview.calendar",
    ...MANAGE_RIGHTS,
  ],
  caps: ["kb.edit", "academy.create", "academy.review"],
  compact: false,
};
const scope = (patch: Partial<ToolScope>): ToolScope => ({ ...everything, ...patch });
const names = (s: ToolScope) => listTools(s).map((t) => t.name);

/**
 * Что агенту недоступно по решению владельца (MCP.md): service-ключ, пароли и
 * ключи интеграций — нигде в коде; функции, которые засчитали бы действие
 * агента самому сотруднику (прочитал статью, прошёл урок или тест), и звонки
 * — не вызываются (имя функции строкой).
 */
const FORBIDDEN_CODE = [
  "portal_login",
  "an_secrets",
  "auth.admin",
  "getSupabaseAdmin",
  "process.env",
];
const FORBIDDEN_CALLS = [
  "kb_mark_read",
  "kb_track_reading",
  "acad_quiz_start",
  "acad_quiz_submit",
  "acad_lesson_complete",
  "chat_call_start",
];

describe("реестр инструментов MCP", () => {
  // Аудит 2026-12-24: файл с 12 инструментами «Задач» был написан, но в реестр
  // не подключён — агенты их не видели.
  test("каждый инструмент из tools/*.server.ts подключён к реестру", async () => {
    const dir = new URL("./tools/", import.meta.url).pathname;
    const { readdirSync, readFileSync } = await import("node:fs");
    const registered = new Set(ALL_TOOLS.map((t) => t.name));
    const lost: string[] = [];
    for (const file of readdirSync(dir)) {
      if (!file.endsWith(".server.ts")) continue;
      const source = readFileSync(dir + file, "utf8");
      for (const m of source.matchAll(/defineTool\(\{\s*name:\s*"([a-z0-9_]+)"/g)) {
        if (!registered.has(m[1])) lost.push(`${file}: ${m[1]}`);
      }
    }
    expect(lost).toEqual([]);
  });

  test("имена: латиница snake_case, до 64 знаков, без повторов, с приставкой раздела", () => {
    const seen = new Set<string>();
    for (const tool of ALL_TOOLS) {
      expect(tool.name).toMatch(/^[a-z][a-z0-9_]{2,63}$/);
      expect(seen.has(tool.name)).toBe(false);
      seen.add(tool.name);
      expect(isMetaTool(tool.name)).toBe(false);
      if (tool.section === "core") continue;
      expect(MCP_SECTIONS).toContain(tool.section);
      expect(tool.name.startsWith(`${tool.section}_`)).toBe(true);
    }
    expect(ALL_TOOLS.length).toBeGreaterThan(200);
  });

  test("описания по-русски и со схемой параметров; у каждого параметра — пояснение", () => {
    for (const tool of ALL_TOOLS) {
      expect(tool.title.length).toBeGreaterThan(3);
      expect(tool.title.length).toBeLessThanOrEqual(80);
      expect(tool.description).toMatch(/[а-яё]/i);
      expect(tool.description.length).toBeGreaterThan(40);
      expect(tool.description.length).toBeLessThan(2500);
    }
    for (const d of listTools(everything)) {
      expect(d.inputSchema.type).toBe("object");
      const props = (d.inputSchema.properties ?? {}) as Record<string, { description?: string }>;
      for (const [key, prop] of Object.entries(props)) {
        if (!prop.description) throw new Error(`${d.name}.${key}: параметр без описания`);
      }
    }
  });

  test("каждый раздел портала представлен; общие инструменты — в любом подключении", () => {
    for (const section of MCP_SECTIONS) {
      expect(ALL_TOOLS.some((t) => t.section === section)).toBe(true);
    }
    const core = names(scope({ sections: [], canWrite: false, rights: [], caps: [] }));
    expect(core).toEqual(["portal_me", "people_find"]);
  });

  test("«только чтение»: ни одного инструмента, который что-то меняет", () => {
    const readOnly = listTools(scope({ canWrite: false }));
    expect(readOnly.length).toBeGreaterThan(50);
    for (const d of readOnly) expect(d.annotations.readOnlyHint).toBe(true);
    for (const tool of ALL_TOOLS) {
      if (tool.destructive) expect(tool.write).toBe(true);
      if (tool.write) {
        expect(toolProblem(tool, scope({ canWrite: false }))).toContain("только чтение");
      }
    }
  });

  test("раздел не выбран в подключении или закрыт сотруднику — его инструментов нет", () => {
    const onlyTasks = names(scope({ sections: ["tasks"] }));
    expect(
      onlyTasks.every((n) => n.startsWith("tasks_") || ["portal_me", "people_find"].includes(n)),
    ).toBe(true);
    expect(onlyTasks).toContain("tasks_create");
    // «Задачи» — тестовый раздел: без права preview.tasks закрыт и агенту.
    const noPreview = names(scope({ rights: ["preview.chats"] }));
    expect(noPreview.some((n) => n.startsWith("tasks_"))).toBe(false);
    expect(noPreview).toContain("chats_send");
    expect(toolProblem(findTool("tasks_create")!, scope({ rights: [] }))).toContain("не открыт");
  });

  test("«Управление»: у каждого инструмента — права; без них его нет", () => {
    const manage = ALL_TOOLS.filter((t) => t.section === "manage");
    expect(manage.length).toBeGreaterThan(20);
    for (const tool of manage) {
      expect(tool.rights.length).toBeGreaterThan(0);
      // «Создаёт клубы» — право поверх «Оргструктуры»: само раздел не открывает.
      for (const r of tool.rights) expect([...MANAGE_RIGHTS, "studios.create"]).toContain(r);
    }
    const employee = names(
      scope({ rights: ["preview.tasks", "preview.chats", "preview.calendar"] }),
    );
    expect(employee.some((n) => n.startsWith("manage_"))).toBe(false);
    const rolesOnly = names(scope({ rights: ["roles.manage"] }));
    expect(rolesOnly).toContain("manage_role_create");
    expect(rolesOnly).not.toContain("manage_agent_revoke");
    expect(rolesOnly).not.toContain("manage_unit_create");
  });

  test("умения: правка баз знаний и ведение «Академии» — только тем, кто это может", () => {
    const reader = names(scope({ caps: [] }));
    expect(reader).toContain("kb_get");
    expect(reader).toContain("kb_search");
    expect(reader).toContain("academy_my_courses");
    for (const n of [
      "kb_create",
      "kb_publish",
      "kb_trash",
      "kb_report_people",
      "academy_course_save",
      "academy_course_full",
      "academy_review_submit",
      "academy_assign",
    ]) {
      expect(reader).not.toContain(n);
    }
    const reviewer = names(scope({ caps: ["academy.review"] }));
    expect(reviewer).toContain("academy_review_submit");
    expect(reviewer).toContain("academy_course_full");
    expect(reviewer).not.toContain("academy_course_save");
    expect(reviewer).not.toContain("academy_assign");
    const author = names(scope({ caps: ["academy.create"] }));
    expect(author).toContain("academy_assign");
    expect(author).not.toContain("academy_review_submit");
    expect(toolProblem(findTool("kb_publish")!, scope({ caps: [] }))).toContain("нет прав");
  });

  test("«инструменты по запросу»: в списке общие и два служебных, каталог — тот же", () => {
    const compact = scope({ compact: true });
    expect(names(compact)).toEqual([
      "portal_me",
      "people_find",
      ...META_DESCRIPTORS.map((d) => d.name),
    ]);
    expect(catalogFor(compact).length).toBe(listTools(everything).length);
    const limited = scope({ compact: true, sections: ["chats"], canWrite: false });
    const catalog = catalogFor(limited).map((i) => i.tool.name);
    expect(catalog).toContain("chats_history");
    expect(catalog).not.toContain("chats_send");
    expect(catalog.some((n) => n.startsWith("tasks_"))).toBe(false);
  });

  test("запрещённого агенту в коде инструментов нет", async () => {
    const glob = new Bun.Glob("*.server.ts");
    let files = 0;
    for await (const file of glob.scan({ cwd: `${import.meta.dir}/tools` })) {
      files += 1;
      const code = await Bun.file(`${import.meta.dir}/tools/${file}`).text();
      for (const word of [...FORBIDDEN_CODE, ...FORBIDDEN_CALLS.map((fn) => `"${fn}"`)]) {
        if (code.includes(word))
          throw new Error(`tools/${file}: «${word}» агенту запрещено (MCP.md)`);
      }
    }
    expect(files).toBeGreaterThan(20);
  });
});
