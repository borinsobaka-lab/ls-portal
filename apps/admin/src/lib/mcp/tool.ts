import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod/v4";

import { MARK_ICONS, type MarkIconKey } from "@/lib/mark-icons";
import { PALETTE, PALETTE_KEYS } from "@/lib/palette";

import type { ToolDescriptor } from "./protocol";
import type { McpSection } from "./sections";

/**
 * Инструмент MCP (MCP.md, решение 6): одно действие портала. Работает
 * клиентом Supabase самого сотрудника (`ctx.db`, `ctx.rpc`) — права проверяет
 * база, как у кнопок портала. Service-ключа у инструментов нет.
 *
 * Правила описания (их читает модель): `description` — что делает, что
 * вернёт, откуда брать id; параметры — с `.describe()`; тексты — Markdown;
 * время — ISO 8601 со смещением. `write` — меняет данные (в подключении
 * «только чтение» такого инструмента нет), `destructive` — удаляет или
 * необратимо меняет (клиент спросит подтверждение).
 */
export type ToolContext = {
  /** Клиент Supabase сотрудника: RLS действует. */
  db: SupabaseClient;
  userId: string;
  /** Сетевые права сотрудника (access_me). */
  rights: readonly string[];
  /** Подключение агента: что ему открыто сейчас. */
  connection: { id: string; name: string; sections: McpSection[]; canWrite: boolean };
  /** RPC от имени сотрудника; ошибка базы — ToolError с понятным текстом. */
  rpc<T = unknown>(fn: string, args?: Record<string, unknown>): Promise<T>;
  /** Полная ссылка на страницу портала: link("/tasks/15"). */
  link(path: string): string;
  /** Имена людей по id (people_cards): кого сотрудник не видит — «Сотрудник». */
  people(ids: Iterable<string | null | undefined>): Promise<Record<string, string>>;
  /** Часовой пояс сотрудника (его настройки портала; по умолчанию Москва). */
  timeZone(): Promise<string>;
};

type Shape = Record<string, z.ZodType>;

/**
 * Что должен уметь сам сотрудник, чтобы инструмент имел смысл: редактор хоть
 * одной базы знаний, «создаёт курсы» или «проверяет ответы» в «Академии».
 * Граница — в базе (RLS и RPC); это только чтобы не показывать агенту
 * инструменты, которые сотруднику всё равно откажут.
 */
export type ToolCap = "kb.edit" | "academy.create" | "academy.review";

export type ToolDef = {
  name: string;
  /** Раздел портала; "core" — общие инструменты, доступны любому подключению. */
  section: McpSection | "core";
  title: string;
  description: string;
  write: boolean;
  destructive: boolean;
  idempotent: boolean;
  /** Нужно любое из этих сетевых прав (инструменты «Управления»). */
  rights: readonly string[];
  /** Нужно любое из этих умений сотрудника; пусто — не нужно. */
  needs: readonly ToolCap[];
  input: z.ZodObject<Shape>;
  run(args: Record<string, unknown>, ctx: ToolContext): Promise<unknown>;
};

/** Инструменты, которые показываем только с одним из умений (`ToolCap`). */
export const withNeeds = (tools: readonly ToolDef[], needs: readonly ToolCap[]): ToolDef[] =>
  tools.map((t) => ({ ...t, needs }));

export function defineTool<S extends Shape>(def: {
  name: string;
  section: McpSection | "core";
  title: string;
  description: string;
  write?: boolean;
  destructive?: boolean;
  idempotent?: boolean;
  rights?: readonly string[];
  input: S;
  run(args: z.infer<z.ZodObject<S>>, ctx: ToolContext): Promise<unknown>;
}): ToolDef {
  return {
    name: def.name,
    section: def.section,
    title: def.title,
    description: def.description.trim().replace(/\s*\n\s*/g, " "),
    write: !!def.write,
    destructive: !!def.destructive,
    idempotent: def.idempotent ?? !def.write,
    rights: def.rights ?? [],
    needs: [],
    input: z.object(def.input),
    run: def.run as ToolDef["run"],
  };
}

/** Отказ инструмента: текст уходит агенту (`isError`), а не падает запрос. */
export class ToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolError";
  }
}

// ---------------------------------------------------------------- схемы

/** Ключи JSON Schema, которые клиентам не нужны и только раздувают список. */
const DROP = new Set(["$schema", "pattern", "additionalProperties"]);

function cleanSchema(node: unknown, inProperties = false): unknown {
  if (Array.isArray(node)) return node.map((n) => cleanSchema(n));
  if (!node || typeof node !== "object") return node;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (!inProperties && DROP.has(key)) continue;
    out[key] = cleanSchema(value, !inProperties && key === "properties");
  }
  return out;
}

export function toolDescriptor(tool: ToolDef): ToolDescriptor {
  const schema = cleanSchema(z.toJSONSchema(tool.input, { io: "input" })) as Record<
    string,
    unknown
  >;
  return {
    name: tool.name,
    title: tool.title,
    description: tool.description,
    inputSchema: { type: "object", properties: {}, ...schema },
    annotations: {
      title: tool.title,
      readOnlyHint: !tool.write,
      destructiveHint: tool.destructive,
      idempotentHint: tool.idempotent,
      // Портал — закрытая система: инструменты не ходят во внешний мир.
      openWorldHint: false,
    },
  };
}

/** Проверка аргументов: значения по умолчанию подставляются, лишние ключи — ошибка. */
export function parseToolArgs(
  tool: ToolDef,
  args: Record<string, unknown>,
): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  const parsed = tool.input.strict().safeParse(args);
  if (parsed.success) return { ok: true, value: parsed.data as Record<string, unknown> };
  const lines = parsed.error.issues.slice(0, 8).map((issue) => {
    const path = issue.path.join(".");
    return path ? `${path}: ${issue.message}` : issue.message;
  });
  return { ok: false, error: `Неверные параметры — ${lines.join("; ")}` };
}

// ---------------------------------------------------------------- ответ

/** Предел ответа инструмента (знаков): у клиентов свои пределы, у Claude Code — около 25 000 токенов. */
export const MAX_RESULT_CHARS = 60_000;

/** Ответ инструмента — компактный JSON; пустые поля убраны, длинный — обрезан с пометкой. */
export function resultText(value: unknown): string {
  if (typeof value === "string") return clip(value);
  const text = JSON.stringify(prune(value) ?? null);
  // Пустой ответ модель читает как сбой — говорим словами.
  if (text === "{}" || text === "[]" || text === "null") return "Ничего не найдено";
  return clip(text);
}

function clip(text: string): string {
  if (text.length <= MAX_RESULT_CHARS) return text;
  return (
    text.slice(0, MAX_RESULT_CHARS) +
    `\n…[ответ обрезан: ${text.length} знаков. Сузьте запрос — фильтры, меньший limit, следующая страница]`
  );
}

/** Без null, пустых строк, пустых массивов и объектов — они только тратят контекст модели. */
export function prune(value: unknown): unknown {
  if (value === null || value === undefined || value === "") return undefined;
  if (Array.isArray(value)) {
    return value.map((v) => prune(v)).filter((v) => v !== undefined);
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value)) {
      const kept = prune(v);
      if (kept === undefined) continue;
      if (Array.isArray(kept) && kept.length === 0) continue;
      if (
        typeof kept === "object" &&
        !Array.isArray(kept) &&
        Object.keys(kept as object).length === 0
      )
        continue;
      out[key] = kept;
    }
    return out;
  }
  return value;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (value: unknown): value is string =>
  typeof value === "string" && UUID.test(value);

/**
 * Id людей из ответа базы: значения полей, чьё имя подходит под `keys`
 * (строка или массив строк), на любой глубине.
 */
export function collectIds(value: unknown, keys: RegExp, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const v of value) collectIds(v, keys, out);
  } else if (value && typeof value === "object") {
    for (const [key, v] of Object.entries(value)) {
      if (keys.test(key)) {
        if (isUuid(v)) out.add(v);
        else if (Array.isArray(v)) for (const item of v) if (isUuid(item)) out.add(item);
      }
      if (v && typeof v === "object") collectIds(v, keys, out);
    }
  }
  return out;
}

// ---------------------------------------------------------------- общие параметры

/** id строки базы (uuid). */
export const zId = (what: string) => z.guid().describe(what);
/** Иконка папки чатов или проекта — ключ набора `lib/mark-icons.ts`. */
/** Цвет из палитры портала (`lib/palette.ts`). */
export const zPaletteColor = z.enum(PALETTE_KEYS);
export const PALETTE_HELP = PALETTE.map((c) => `${c.key} — ${c.label.toLowerCase()}`).join(", ");

export const zMarkIcon = z.enum(MARK_ICONS.map((i) => i.key) as [MarkIconKey, ...MarkIconKey[]]);
export const zLimit = (max: number, def: number) =>
  z.number().int().min(1).max(max).default(def).describe(`Сколько строк вернуть (до ${max})`);
/**
 * Момент времени: ISO 8601 ОБЯЗАТЕЛЬНО со смещением («2026-12-25T10:00:00+03:00»
 * или «…Z»). Без смещения сервер прочитал бы время как UTC, и «10:00» у
 * сотрудника в Москве стало бы 13:00 — поэтому такое значение не принимаем.
 */
const MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:?\d{2})$/;
export const isMoment = (v: string) => MOMENT.test(v) && !Number.isNaN(Date.parse(v));
export const zMoment = (what: string) =>
  z
    .string()
    .refine(isMoment, {
      message:
        "нужен момент времени ISO 8601 со смещением часового пояса, например 2026-12-25T10:00:00+03:00 (пояс сотрудника — в portal_me)",
    })
    .describe(`${what} — ISO 8601 со смещением, например 2026-12-25T10:00:00+03:00`);
/** Дата: ГГГГ-ММ-ДД. */
export const zDate = (what: string) =>
  z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "нужна дата ГГГГ-ММ-ДД")
    .describe(`${what} — дата ГГГГ-ММ-ДД`);
