import { META_DESCRIPTORS, type CatalogItem } from "./catalog";
import type { ToolDescriptor } from "./protocol";
import { sectionOpen } from "./sections";
import { toolDescriptor, type ToolCap, type ToolDef } from "./tool";
import { ACADEMY_TOOLS } from "./tools/academy.server";
import { CALENDAR_TOOLS } from "./tools/calendar.server";
import { CHAT_TOOLS } from "./tools/chats.server";
import { COMPANY_TOOLS } from "./tools/company.server";
import { KB_TOOLS } from "./tools/kb.server";
import { MANAGE_TOOLS } from "./tools/manage.server";
import { NOTIFICATION_TOOLS } from "./tools/notifications.server";
import { PORTAL_TOOLS } from "./tools/portal.server";
import { TASK_TOOLS } from "./tools/tasks.server";

/**
 * Реестр инструментов MCP. Новый инструмент — в файле своего раздела
 * (`tools/<раздел>.server.ts`), сюда попадает сам. Имена уникальны, до 64
 * знаков (предел клиентов), латиницей — проверяет тест реестра.
 */
export const ALL_TOOLS: readonly ToolDef[] = [
  ...PORTAL_TOOLS,
  ...TASK_TOOLS,
  ...CHAT_TOOLS,
  ...CALENDAR_TOOLS,
  ...KB_TOOLS,
  ...ACADEMY_TOOLS,
  ...COMPANY_TOOLS,
  ...NOTIFICATION_TOOLS,
  ...MANAGE_TOOLS,
];

const BY_NAME = new Map(ALL_TOOLS.map((t) => [t.name, t]));
const DESCRIPTORS = new Map<string, ToolDescriptor>();

export type ToolScope = {
  /** Разделы подключения (что сотрудник открыл агенту). */
  sections: readonly string[];
  canWrite: boolean;
  /** Сетевые права сотрудника сейчас. */
  rights: readonly string[];
  /** Что умеет сотрудник: редактор баз знаний, команда «Академии». */
  caps: readonly ToolCap[];
  /** «Инструменты по запросу»: в списке — только общие и поиск по каталогу. */
  compact: boolean;
};

/** Почему инструмент недоступен этому подключению; null — доступен. */
export function toolProblem(tool: ToolDef, scope: ToolScope): string | null {
  const section = tool.section;
  if (section !== "core") {
    if (!scope.sections.includes(section)) {
      return "Этот раздел не открыт подключению — сотрудник может открыть его в портале: «Мой аккаунт» → «ИИ-агенты»";
    }
    if (!sectionOpen(section, scope.rights)) return "Этот раздел портала сотруднику не открыт";
  }
  if (tool.rights.length > 0 && !tool.rights.some((r) => scope.rights.includes(r))) {
    return "У сотрудника нет прав на это действие";
  }
  if (tool.needs.length > 0 && !tool.needs.some((c) => scope.caps.includes(c))) {
    return "У сотрудника нет прав на это действие";
  }
  if (tool.write && !scope.canWrite) {
    return "Подключение — «только чтение»: действия сотрудник разрешает в портале: «Мой аккаунт» → «ИИ-агенты»";
  }
  return null;
}

export function findTool(name: string): ToolDef | undefined {
  return BY_NAME.get(name);
}

const descriptor = (tool: ToolDef): ToolDescriptor => {
  let d = DESCRIPTORS.get(tool.name);
  if (!d) {
    d = toolDescriptor(tool);
    DESCRIPTORS.set(tool.name, d);
  }
  return d;
};

/** Всё, что доступно подключению, — каталог для поиска «по запросу». */
export function catalogFor(scope: ToolScope): CatalogItem[] {
  return ALL_TOOLS.filter((tool) => !toolProblem(tool, scope)).map((tool) => ({
    section: tool.section,
    tool: descriptor(tool),
  }));
}

/**
 * Инструменты, которые видит подключение. В режиме «по запросу» — общие
 * (кто я, поиск человека) и два служебных: поиск по каталогу и запуск.
 */
export function listTools(scope: ToolScope): ToolDescriptor[] {
  const all = catalogFor(scope);
  if (!scope.compact) return all.map((i) => i.tool);
  return [...all.filter((i) => i.section === "core").map((i) => i.tool), ...META_DESCRIPTORS];
}
