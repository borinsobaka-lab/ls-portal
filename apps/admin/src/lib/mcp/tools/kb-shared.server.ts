import { z } from "zod/v4";

import type { KbBase, KbTreeNode } from "@/lib/kb/types";

import { dbErrorText, type DbError } from "../errors";
import { mergeMarkdownDoc, type Block } from "../markdown";
import { zonedIso } from "../time";
import { ToolError, type ToolContext } from "../tool";

/**
 * Общее для инструментов «Базы знаний» (`kb.server.ts` и `kb-*.server.ts`):
 * чтение таблиц под RLS сотрудника (как портал — `lib/kb/data.ts`), базы и
 * уровень сотрудника в них, узел дерева, имена авторов, выдача длинного
 * текста частями, Markdown → документ статьи без потери оформления.
 */

// ---------------------------------------------------------------- таблицы под RLS

type Reply<T> = PromiseLike<{ data: T | null; error: DbError | null }>;

/** Запрос к таблице клиентом сотрудника; отказ базы — понятным текстом агенту. */
export async function rows<T>(query: Reply<T[]>): Promise<T[]> {
  const { data, error } = await query;
  if (error) throw new ToolError(dbErrorText(error));
  return data ?? [];
}

/**
 * Все строки запроса: PostgREST отдаёт не больше 1000 за ответ и молча режет
 * остальное — листаем по 1000. `page` получает границы и обязан задать порядок.
 */
export async function allRows<T>(page: (from: number, to: number) => Reply<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const part = await rows(page(from, from + 999));
    out.push(...part);
    if (part.length < 1000) return out;
  }
}

/** Ответ записи без строк (upsert, delete): ошибка базы — отказом инструмента. */
export function ensure(error: DbError | null): void {
  if (error) throw new ToolError(dbErrorText(error));
}

/** Запись в таблицу: RLS молча не пускает к чужой строке — тогда строк в ответе нет. */
export async function changed<T>(query: Reply<T[]>, what = "этой базы знаний"): Promise<T[]> {
  const out = await rows(query);
  if (out.length === 0) throw new ToolError(`Не найдено или нет права на правку ${what}`);
  return out;
}

/** Id пачками: длинный список в адресе запроса PostgREST не помещается. */
export function chunks<T>(list: readonly T[], size = 100): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

// ---------------------------------------------------------------- базы и уровень

export type KbLevel = "view" | "edit" | "manage";
export type Base = Pick<KbBase, "id" | "title" | "description" | "sort_order" | "protect_content">;
/** Строка дерева (без текста статьи) + папки выше. */
export type Node = KbTreeNode & { path: string[] };

export const NODE_COLUMNS =
  "id, base_id, parent_id, kind, title, description, icon, protect, feedback_enabled, pager_enabled, sort_order, status, reader_visible, created_at, updated_at, published_at, published_by, author_id, access_custom, access_node_id, path";

export const LEVEL_HELP =
  "Уровень сотрудника в базе: view — читатель (видит только опубликованное), edit — редактор (пишет и публикует статьи), manage — администратор баз.";

export const STATUS_LABEL: Record<string, string> = {
  draft: "черновик",
  published: "опубликовано",
  archived: "в архиве",
};

/** Базы, открытые сотруднику (RLS), в порядке портала. */
export async function loadBases(ctx: ToolContext): Promise<Base[]> {
  return rows<Base>(
    ctx.db
      .from("kb_bases")
      .select("id, title, description, sort_order, protect_content")
      .order("sort_order")
      .order("created_at"),
  );
}

/** Уровень сотрудника в базах — как считает портал (use-admin-access): право или выданный доступ. */
export async function loadLevels(ctx: ToolContext): Promise<(baseId: string) => KbLevel> {
  if (ctx.rights.includes("kb.admin")) return () => "manage";
  const grants = await rows<{ base_id: string; level: "view" | "edit" }>(
    ctx.db
      .from("kb_grants")
      .select("base_id, level")
      .eq("subject_type", "user")
      .eq("subject_id", ctx.userId)
      .is("node_id", null),
  );
  const map = new Map(grants.map((g) => [g.base_id, g.level]));
  // База видна, а строки доступа нет — открыт только раздел базы («Кто видит»).
  return (baseId) => map.get(baseId) ?? "view";
}

export const canEdit = (level: KbLevel) => level !== "view";

export async function loadBase(ctx: ToolContext, baseId: string): Promise<Base> {
  const [base] = await rows<Base>(
    ctx.db
      .from("kb_bases")
      .select("id, title, description, sort_order, protect_content")
      .eq("id", baseId),
  );
  if (!base) throw new ToolError("База знаний не найдена или закрыта сотруднику");
  return base;
}

/** База и уровень сотрудника в ней. */
export async function baseWithLevel(ctx: ToolContext, baseId: string) {
  const [base, levels] = await Promise.all([loadBase(ctx, baseId), loadLevels(ctx)]);
  return { base, level: levels(baseId) };
}

// ---------------------------------------------------------------- дерево

const NOT_FOUND = "Статья или папка не найдена либо закрыта сотруднику";

export async function loadNode(ctx: ToolContext, nodeId: string): Promise<Node> {
  const [node] = await rows<Node>(ctx.db.from("kb_nodes").select(NODE_COLUMNS).eq("id", nodeId));
  if (!node) throw new ToolError(NOT_FOUND);
  return node;
}

/** Узел с опубликованным текстом (документ BlockNote). */
export async function loadNodeFull(
  ctx: ToolContext,
  nodeId: string,
): Promise<Node & { content: unknown[] | null }> {
  const [node] = await rows<Node & { content: unknown[] | null }>(
    ctx.db.from("kb_nodes").select(`${NODE_COLUMNS}, content`).eq("id", nodeId),
  );
  if (!node) throw new ToolError(NOT_FOUND);
  return node;
}

export async function requireArticle(ctx: ToolContext, nodeId: string): Promise<Node> {
  const node = await loadNode(ctx, nodeId);
  if (node.kind !== "article") throw new ToolError("Это папка, а действие — только для статьи");
  return node;
}

/** Всё дерево базы без текста статей — страницами по 1000 строк. */
export async function loadTree(ctx: ToolContext, baseId: string): Promise<Node[]> {
  const out: Node[] = [];
  for (let from = 0; ; from += 1000) {
    const page = await rows<Node>(
      ctx.db
        .from("kb_nodes")
        .select(NODE_COLUMNS)
        .eq("base_id", baseId)
        .order("sort_order")
        .order("created_at")
        .order("id")
        .range(from, from + 999),
    );
    out.push(...page);
    if (page.length < 1000) return out;
  }
}

/** Названия узлов по id (папки и статьи выше — для «пути»): чего сотрудник не видит, того нет. */
export async function loadTitles(
  ctx: ToolContext,
  ids: Iterable<string>,
): Promise<Map<string, string>> {
  const unique = [...new Set(ids)];
  const out = new Map<string, string>();
  for (const part of chunks(unique)) {
    const found = await rows<{ id: string; title: string }>(
      ctx.db.from("kb_nodes").select("id, title").in("id", part),
    );
    for (const n of found) out.set(n.id, n.title || "Без названия");
  }
  return out;
}

/** «Раздел › Папка» — папки и статьи выше узла. */
export function pathText(node: Pick<Node, "path">, titles: Map<string, string>): string {
  return (node.path ?? [])
    .map((id) => titles.get(id))
    .filter(Boolean)
    .join(" › ");
}

export const nodeUrl = (ctx: ToolContext, node: Pick<Node, "id" | "base_id">) =>
  ctx.link(`/kb/${node.base_id}/${node.id}`);

/** Черновик правок статьи (только редактору; читателю RLS не отдаёт). */
export type Draft = {
  node_id: string;
  content: unknown[];
  updated_by: string | null;
  updated_at: string;
};

/** Есть ли черновик, кто и когда правил — без текста (он бывает большим). */
export async function loadDraftMeta(
  ctx: ToolContext,
  nodeId: string,
): Promise<Omit<Draft, "content"> | null> {
  const [draft] = await rows<Omit<Draft, "content">>(
    ctx.db.from("kb_drafts").select("node_id, updated_by, updated_at").eq("node_id", nodeId),
  );
  return draft ?? null;
}

export async function loadDraft(ctx: ToolContext, nodeId: string): Promise<Draft | null> {
  const [draft] = await rows<Draft>(
    ctx.db
      .from("kb_drafts")
      .select("node_id, content, updated_by, updated_at")
      .eq("node_id", nodeId),
  );
  return draft ?? null;
}

// ---------------------------------------------------------------- люди

/**
 * Имена авторов и редакторов базы — как в портале (RPC kb_authors: профили
 * других клубов RLS не отдаёт); кого там нет — справочником людей портала.
 */
export async function kbNames(
  ctx: ToolContext,
  baseIds: Iterable<string>,
  ids: Iterable<string | null | undefined>,
): Promise<Record<string, string>> {
  const wanted = new Set([...ids].filter((v): v is string => !!v));
  if (wanted.size === 0) return {};
  const names: Record<string, string> = {};
  await Promise.all(
    [...new Set(baseIds)].map(async (baseId) => {
      const authors = await ctx.rpc<{ user_id: string; full_name: string | null }[]>("kb_authors", {
        p_base: baseId,
      });
      for (const a of authors ?? []) if (a.full_name) names[a.user_id] = a.full_name;
    }),
  );
  const missing = [...wanted].filter((id) => !names[id]);
  if (missing.length > 0) Object.assign(names, await ctx.people(missing));
  return names;
}

export const person = (id: string | null | undefined, names: Record<string, string>) =>
  id ? { id, name: names[id] ?? "Сотрудник" } : undefined;

// ---------------------------------------------------------------- защита содержимого

/**
 * «Защита содержимого» статьи (запрет копирования, водяной знак): читателю
 * портал не даёт выделить и скопировать текст. Агент читателя текст такой
 * статьи не получает — иначе защита снималась бы одним вызовом. Редактору
 * (он копирует и в портале) текст отдаётся. Решение — в отчёте исполнителя;
 * отменить — поставить false.
 */
export const WITHHOLD_PROTECTED_FROM_READERS = true;

export function protectedOn(node: Pick<Node, "protect">, base: Pick<Base, "protect_content">) {
  return node.protect === "on" || (node.protect === "inherit" && base.protect_content);
}

export function withheld(
  node: Pick<Node, "protect">,
  base: Pick<Base, "protect_content">,
  level: KbLevel,
): boolean {
  return WITHHOLD_PROTECTED_FROM_READERS && !canEdit(level) && protectedOn(node, base);
}

export const WITHHELD_NOTE =
  "У статьи включена защита содержимого (запрет копирования): текст агенту не передаётся — сотрудник читает её в портале по ссылке url";

// ---------------------------------------------------------------- длинный текст частями

/** Больше знаков за вызов нельзя: с названием, оглавлением и ссылками ответ должен уложиться в предел. */
export const MAX_PART_CHARS = 40_000;

export const zOffset = z
  .number()
  .int()
  .min(0)
  .default(0)
  .describe(
    "С какого знака текста начать (next_offset из прошлого ответа); по умолчанию — с начала",
  );
export const zMaxChars = z
  .number()
  .int()
  .min(1000)
  .max(MAX_PART_CHARS)
  .default(30_000)
  .describe(`Сколько знаков текста вернуть за вызов (до ${MAX_PART_CHARS})`);

/** Заголовки Markdown с позицией в тексте — короткое оглавление длинной статьи. */
function outline(md: string): { heading: string; offset: number }[] {
  const out: { heading: string; offset: number }[] = [];
  const re = /^(#{1,6}) +(.+)$/gm;
  for (let m = re.exec(md); m && out.length < 60; m = re.exec(md)) {
    out.push({ heading: `${m[1]} ${m[2].trim()}`.slice(0, 80), offset: m.index });
  }
  return out;
}

/**
 * Часть текста. Рвётся только по границе блока (пустая строка), а внутри
 * очень большого блока (таблица) — по границе строки; текст не подрезается.
 * `join_next` говорит, чем склеить часть со следующей, — склейка всех частей
 * даёт исходный текст знак в знак.
 */
export function pageText(md: string, offset: number, maxChars: number) {
  const total = md.length;
  const start = Math.min(offset, total);
  let end = total;
  let next = total;
  let join: string | undefined;
  if (start + maxChars < total) {
    const limit = start + maxChars;
    const block = md.lastIndexOf("\n\n", limit);
    const line = md.lastIndexOf("\n", limit);
    // Граница блока — если часть выйдет не меньше половины окна; иначе граница строки.
    const half = start + maxChars / 2;
    const atBlock = block > half || (block > start && line <= half);
    if (atBlock) {
      end = block;
      next = block + 2;
      join = "пустой строкой (два перевода строки)";
    } else if (line > start) {
      end = line;
      next = line + 1;
      join = "одним переводом строки (часть оборвана внутри большого блока — таблицы или списка)";
    } else {
      end = limit;
      next = limit;
      join = "без разделителя (часть оборвана посреди строки)";
    }
  }
  const more = next < total;
  return {
    text: md.slice(start, end),
    total_chars: total,
    part: start > 0 || more ? `знаки ${start}–${end} из ${total}` : undefined,
    next_offset: more ? next : undefined,
    join_next: more ? join : undefined,
    outline: more && start === 0 ? outline(md) : undefined,
  };
}

export const PARTS_HELP =
  "Длинный текст приходит частями: next_offset в ответе — передайте его в offset, чтобы получить продолжение; join_next — чем склеить эту часть со следующей; outline — заголовки с позициями (offset), по ним можно перейти сразу к нужному месту.";

// ---------------------------------------------------------------- Markdown → документ

/** Блоки, которые Markdown передаёт текстом; остальные — меткой {{block:…}}. */
const MD_TYPES = new Set([
  "paragraph",
  "heading",
  "quote",
  "bulletListItem",
  "numberedListItem",
  "checkListItem",
  "table",
  "divider",
]);

const isBlock = (v: unknown): v is Block =>
  !!v && typeof v === "object" && typeof (v as { type?: unknown }).type === "string";

function walk(blocks: unknown, visit: (b: Block) => void) {
  if (!Array.isArray(blocks)) return;
  for (const b of blocks) {
    if (!isBlock(b)) continue;
    visit(b);
    walk(b.children, visit);
  }
}

/**
 * Markdown агента → документ статьи (`mergeMarkdownDoc`): блок, который в
 * Markdown не изменился, остаётся прежним целиком — с цветом, выравниванием,
 * подчёркиванием, шириной колонок таблицы; изменённый наследует id и
 * оформление; метки `{{block:id}}` возвращают картинки и файлы. Текст из
 * kb_draft_get без правок даёт тот же документ.
 */
export function mergeMarkdown(markdown: string, previous: unknown) {
  return mergeMarkdownDoc(markdown, previous);
}

const SPECIAL_LABEL: Record<string, string> = {
  image: "картинка",
  video: "видео",
  audio: "аудио",
  file: "файл",
  pdf: "PDF",
  gallery: "картинки в ряд",
  embed: "видео с сервиса",
  columns: "колонки",
  column: "колонка",
  toggleListItem: "спойлер",
};

/** Картинки, файлы и прочие блоки-метки прежнего документа, которых в новом нет. */
export function removedSpecialBlocks(previous: unknown, next: unknown): string[] {
  const kept = new Set<string>();
  walk(next, (b) => kept.add(b.id));
  const out: string[] = [];
  walk(previous, (b) => {
    if (MD_TYPES.has(b.type) || kept.has(b.id)) return;
    const props = (b.props ?? {}) as Record<string, unknown>;
    const name = [props.name, props.caption].find((v) => typeof v === "string" && v.trim());
    out.push(`${SPECIAL_LABEL[b.type] ?? b.type}${name ? ` «${String(name)}»` : ""}`);
  });
  return out;
}

/** Есть ли в документе свои файлы (`kbfile:` в любом поле блока). */
export function hasFiles(doc: unknown): boolean {
  return JSON.stringify(doc ?? null).includes("kbfile:");
}

const TEMPLATE_FILE = /kbfile:templates\//;

/**
 * Документ шаблона для новой статьи: блоки с файлами из папки шаблона
 * (`kbfile:templates/…`) читатели статьи не увидели бы — вместо них абзац с
 * предупреждением. Сколько заменено — `replaced`.
 */
export function withoutTemplateFiles(doc: unknown[]): { doc: unknown[]; replaced: number } {
  let replaced = 0;
  const clean = (blocks: unknown[]): unknown[] =>
    blocks.map((raw) => {
      if (!isBlock(raw)) return raw;
      const { children, ...own } = raw;
      if (!MD_TYPES.has(raw.type) && TEMPLATE_FILE.test(JSON.stringify(own))) {
        replaced += 1;
        const props = (raw.props ?? {}) as Record<string, unknown>;
        const name = [props.name, props.caption].find((v) => typeof v === "string" && v.trim());
        return {
          id: raw.id,
          type: "paragraph",
          props: { textColor: "default", backgroundColor: "default", textAlignment: "left" },
          content: [
            {
              type: "text",
              text: `[Здесь в шаблоне ${SPECIAL_LABEL[raw.type] ?? "файл"}${name ? ` «${String(name)}»` : ""} — загрузите в портале]`,
              styles: { italic: true },
            },
          ],
          children: [],
        };
      }
      return Array.isArray(children) ? { ...own, children: clean(children) } : raw;
    });
  return { doc: clean(doc), replaced };
}

export const MARKDOWN_HELP =
  "Текст — Markdown: заголовки #, ##, ###, списки, чек-листы «- [ ]», таблицы, **жирный**, *курсив*, ссылки; упомянуть человека — [@Имя](mention:id) (id из people_find). Картинки, файлы, видео видны строками-метками {{block:id …}}, колонки и спойлеры — парой меток {{block:id …}} … {{/block:id}} с их текстом между ними (его можно править). Оставьте метки на месте (их можно переставить) — блок сохранится; уберёте метку — блок будет удалён из статьи. Новые картинки и файлы агент добавить не может — их загружают в портале.";

// ---------------------------------------------------------------- вид строки

/** Строка статьи или папки для списков: коротко, со ссылкой. */
export function nodeBrief(
  ctx: ToolContext,
  node: Node,
  tz: string,
  extra: { path?: string; base?: string; author?: string } = {},
) {
  return {
    id: node.id,
    kind: node.kind === "folder" ? "folder" : undefined,
    title: node.title || "Без названия",
    base: extra.base,
    path: extra.path,
    status: node.status === "published" ? undefined : STATUS_LABEL[node.status],
    // Опубликована, но раздел выше скрыт — читатели её не видят.
    hidden_from_readers: node.status === "published" && !node.reader_visible ? true : undefined,
    author: extra.author,
    updated_at: zonedIso(node.updated_at, tz),
    url: nodeUrl(ctx, node),
  };
}

export const zNode = (what = "Статья или папка") =>
  z
    .guid()
    .describe(
      `${what} — id из kb_tree, kb_search или kb_articles (он же в ссылке /kb/<база>/<id>)`,
    );
export const zBase = (what = "База знаний") => z.guid().describe(`${what} — id из kb_bases`);
