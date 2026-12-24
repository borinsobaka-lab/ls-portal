/**
 * «Инструменты по запросу» (MCP.md): подключению с таким режимом сервер
 * отдаёт не весь список (у суперадминистратора — больше 200 инструментов,
 * сотни килобайт описаний), а два служебных: поиск по каталогу и запуск
 * найденного. Права те же — запуск идёт обычным путём (раздел, режим
 * «только чтение», права сотрудника, журнал под именем настоящего инструмента).
 */
import type { ToolDescriptor } from "./protocol";
import { MCP_SECTION_LABEL, MCP_SECTIONS, type McpSection } from "./sections";

export const TOOLS_FIND = "portal_tools_find";
export const TOOL_RUN = "portal_tool_run";

/** Сколько определений с параметрами отдаём за один поиск. */
const MAX_DETAILED = 12;

export type CatalogItem = { section: McpSection | "core"; tool: ToolDescriptor };

const hint = { openWorldHint: false } as const;

export const META_DESCRIPTORS: readonly ToolDescriptor[] = [
  {
    name: TOOLS_FIND,
    title: "Найти инструмент портала",
    description:
      "Каталог инструментов портала: что можно прочитать и сделать от имени сотрудника. Без параметров — обзор: разделы и названия всех доступных инструментов. С query (слова по-русски: «поставить задачу», «переписка чата», «события календаря») и/или section — подходящие инструменты с описанием и параметрами. С names — точные определения названных инструментов. Найденный инструмент выполняет portal_tool_run.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", maxLength: 200, description: "Что нужно сделать — словами" },
        section: {
          type: "string",
          enum: [...MCP_SECTIONS],
          description:
            "Раздел портала: " +
            MCP_SECTIONS.map((s) => `${s} — ${MCP_SECTION_LABEL[s]}`).join(", "),
        },
        names: {
          type: "array",
          maxItems: MAX_DETAILED,
          items: { type: "string" },
          description: "Имена инструментов из обзора — вернуть их описание и параметры",
        },
      },
    },
    annotations: {
      title: "Найти инструмент портала",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      ...hint,
    },
  },
  {
    name: TOOL_RUN,
    title: "Выполнить инструмент портала",
    description:
      "Выполняет инструмент портала по имени из portal_tools_find — с параметрами по его схеме (arguments). Инструменты чтения ничего не меняют; действия (в каталоге помечены «действие» и «удаление») выполняются от имени сотрудника — убедитесь, что он просил именно этого.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Имя инструмента из portal_tools_find" },
        arguments: {
          type: "object",
          description: "Параметры инструмента по его схеме; без параметров — {}",
        },
      },
      required: ["name"],
    },
    annotations: {
      title: "Выполнить инструмент портала",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      ...hint,
    },
  },
];

export const isMetaTool = (name: string) => name === TOOLS_FIND || name === TOOL_RUN;

const kindOf = (t: ToolDescriptor) =>
  t.annotations.readOnlyHint ? "чтение" : t.annotations.destructiveHint ? "удаление" : "действие";

const detailed = (t: ToolDescriptor) => ({
  name: t.name,
  title: t.title,
  kind: kindOf(t),
  description: t.description,
  arguments: t.inputSchema,
});

/** Слова запроса: без регистра, «ё» = «е», основа — первые буквы (падежи и числа). */
function stems(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/ё/g, "е")
    .split(/[^a-zа-я0-9]+/)
    .filter((w) => w.length >= 2)
    .map((w) => (w.length > 4 ? w.slice(0, Math.max(3, w.length - 2)) : w));
}

function score(item: CatalogItem, words: string[]): number {
  const t = item.tool;
  const name = t.name.toLowerCase();
  const title = t.title.toLowerCase().replace(/ё/g, "е");
  const text = t.description.toLowerCase().replace(/ё/g, "е");
  let total = 0;
  for (const w of words) {
    if (name.includes(w)) total += 5;
    else if (title.includes(w)) total += 4;
    else if (text.includes(w)) total += 1;
    else return 0;
  }
  return total;
}

export type FindArgs = { query?: string; section?: string; names?: string[] };

/** Разбор параметров поиска; строка — текст ошибки агенту. */
export function parseFindArgs(args: Record<string, unknown>): FindArgs | string {
  const out: FindArgs = {};
  for (const key of Object.keys(args)) {
    if (!["query", "section", "names"].includes(key)) return `Неизвестный параметр: ${key}`;
  }
  if (args.query != null) {
    if (typeof args.query !== "string") return "query — строка";
    out.query = args.query.slice(0, 200);
  }
  if (args.section != null) {
    if (!MCP_SECTIONS.includes(args.section as McpSection)) {
      return `section — один из: ${MCP_SECTIONS.join(", ")}`;
    }
    out.section = args.section as string;
  }
  if (args.names != null) {
    if (!Array.isArray(args.names) || args.names.some((n) => typeof n !== "string")) {
      return "names — список имён инструментов";
    }
    out.names = (args.names as string[]).slice(0, MAX_DETAILED);
  }
  return out;
}

/** Ответ поиска по каталогу — из инструментов, доступных подключению. */
export function findInCatalog(items: readonly CatalogItem[], args: FindArgs): unknown {
  if (args.names?.length) {
    const byName = new Map(items.map((i) => [i.tool.name, i.tool]));
    const found = args.names.flatMap((n) => (byName.has(n) ? [detailed(byName.get(n)!)] : []));
    const missing = args.names.filter((n) => !byName.has(n));
    return { tools: found, ...(missing.length ? { not_available: missing } : {}) };
  }
  const pool = args.section ? items.filter((i) => i.section === args.section) : items;
  const words = args.query ? stems(args.query) : [];
  if (words.length === 0 && !args.section) {
    // Обзор: разделы и названия — определения запрашивают через names или query.
    const sections = [...new Set(pool.map((i) => i.section))].map((section) => ({
      section,
      label: section === "core" ? "Общее" : MCP_SECTION_LABEL[section],
      tools: pool
        .filter((i) => i.section === section)
        .map((i) => `${i.tool.name} — ${i.tool.title} (${kindOf(i.tool)})`),
    }));
    return {
      total: pool.length,
      sections,
      next: "Параметры инструмента — portal_tools_find с names или query; выполнить — portal_tool_run",
    };
  }
  const ranked = words.length
    ? pool
        .map((item) => ({ item, s: score(item, words) }))
        .filter((r) => r.s > 0)
        .sort((a, b) => b.s - a.s)
        .map((r) => r.item)
    : [...pool];
  if (ranked.length === 0) {
    return {
      tools: [],
      note: "Ничего не нашлось — попробуйте другие слова или вызовите без параметров: обзор всех инструментов",
    };
  }
  const top = ranked.slice(0, MAX_DETAILED).map((i) => detailed(i.tool));
  const rest = ranked.slice(MAX_DETAILED).map((i) => `${i.tool.name} — ${i.tool.title}`);
  return { tools: top, ...(rest.length ? { more: rest } : {}) };
}
