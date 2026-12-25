import { z } from "zod/v4";

import { articleCount, childrenOf, indexTree, readerNodes } from "@/lib/kb/tree";

import { blocksToMarkdown } from "../markdown";
import { zonedIso } from "../time";
import { defineTool, ToolError, withNeeds, zLimit, type ToolContext, type ToolDef } from "../tool";
import { KB_EDIT_TOOLS } from "./kb-edit.server";
import { KB_MANAGE_TOOLS } from "./kb-manage.server";
import { KB_REPORT_TOOLS } from "./kb-reports.server";
import {
  allRows,
  baseWithLevel,
  canEdit,
  chunks,
  ensure,
  kbNames,
  LEVEL_HELP,
  loadBase,
  loadBases,
  loadDraftMeta,
  loadLevels,
  loadNode,
  loadNodeFull,
  loadTitles,
  loadTree,
  NODE_COLUMNS,
  nodeBrief,
  nodeUrl,
  pageText,
  PARTS_HELP,
  pathText,
  person,
  protectedOn,
  rows,
  STATUS_LABEL,
  withheld,
  WITHHELD_NOTE,
  zBase,
  zMaxChars,
  zNode,
  zOffset,
  type Base,
  type Node,
} from "./kb-shared.server";

/**
 * «База знаний» — чтение: базы, дерево, статья в Markdown, поиск, теги,
 * избранное. Читает таблицы под RLS сотрудника, как портал (`lib/kb/data.ts`):
 * читателю база отдаёт только опубликованное и только открытые ему разделы.
 *
 * Чтение агентом НЕ засчитывается сотруднику как прочитанное: `kb_mark_read`,
 * `kb_track_reading`, `kb_log_search*`, `kb_rate` здесь не вызываются —
 * аналитика чтения показывает руководителям, что читал человек, а не агент.
 * Личные отметки чек-листов (`kb_checks`) тоже не трогаются.
 *
 * Редактору — `kb-edit.server.ts` (статьи, черновики, публикация, теги) и
 * `kb-manage.server.ts` (корзина, версии, «Кто видит», шаблоны); аналитика —
 * `kb-reports.server.ts`.
 */

/** Начало дня (полночь) в поясе сотрудника — моментом со смещением. */
export function dayStart(date: string, timeZone: string): string {
  const iso = zonedIso(new Date(`${date}T12:00:00Z`), timeZone) ?? "";
  const offset = /[+-]\d{2}:\d{2}$/.exec(iso)?.[0] ?? "+03:00";
  return `${date}T00:00:00${offset}`;
}

const zOffsetRows = z
  .number()
  .int()
  .min(0)
  .default(0)
  .describe("Сколько строк пропустить (следующая страница)");

// ================================================================ базы

const bases = defineTool({
  name: "kb_bases",
  section: "kb",
  title: "Базы знаний",
  description: `Базы знаний, открытые сотруднику: id, название, описание, число статей, уровень сотрудника и ссылка.
    ${LEVEL_HELP} С id базы работают kb_tree, kb_search, kb_articles, kb_tags. Вызывайте первым в разделе.`,
  input: {},
  async run(_a, ctx) {
    const [list, levels] = await Promise.all([loadBases(ctx), loadLevels(ctx)]);
    const counts = await Promise.all(
      list.map(async (b) => {
        const { count, error } = await ctx.db
          .from("kb_nodes")
          .select("id", { count: "exact", head: true })
          .eq("base_id", b.id)
          .eq("kind", "article");
        return error ? undefined : (count ?? 0);
      }),
    );
    return {
      bases: list.map((b, i) => ({
        id: b.id,
        title: b.title,
        description: b.description,
        level: levels(b.id),
        articles: counts[i],
        content_protected: b.protect_content || undefined,
        url: ctx.link(`/kb/${b.id}`),
      })),
    };
  },
});

// ================================================================ дерево

type TreeView = {
  id: string;
  kind?: "folder";
  title: string;
  status?: string;
  has_draft?: true;
  restricted?: true;
  articles_inside?: number;
  children?: TreeView[];
  children_hidden?: number;
};

const tree = defineTool({
  name: "kb_tree",
  section: "kb",
  title: "Содержание базы знаний",
  description: `Дерево базы: разделы (папки верхнего уровня), папки и статьи с названиями и вложенностью — как меню
    базы в портале. У статьи могут быть вложенные статьи (children). Узел без kind — статья, kind = folder — папка.
    status есть только у неопубликованного (черновик, в архиве — их видит редактор), has_draft — у статьи есть
    неопубликованные правки, restricted — у узла свой список «Кто видит». Большая база отдаётся частями: depth —
    сколько уровней показать, max_nodes — сколько узлов; у узла, чьё содержимое не поместилось, — children_hidden
    (сколько вложенных не показано) и articles_inside (статей внутри на любой глубине): вызовите kb_tree с
    parent_id этого узла. Текст статьи — kb_get.`,
  input: {
    base_id: zBase(),
    parent_id: zNode("Показать только содержимое этой папки или статьи").optional(),
    depth: z
      .number()
      .int()
      .min(1)
      .max(12)
      .default(4)
      .describe("Сколько уровней вложенности показать"),
    max_nodes: z
      .number()
      .int()
      .min(10)
      .max(600)
      .default(250)
      .describe("Сколько узлов вернуть (до 600)"),
    folders_only: z
      .boolean()
      .default(false)
      .describe("Только папки — карта разделов большой базы без статей"),
  },
  async run(a, ctx) {
    const [{ base, level }, all] = await Promise.all([
      baseWithLevel(ctx, a.base_id),
      loadTree(ctx, a.base_id),
    ]);
    const editor = canEdit(level);
    // Читателю, как в портале, пустые папки не показываются.
    const visible = editor ? all : (readerNodes(all) as Node[]);
    const index = indexTree(visible);
    const root = a.parent_id ? index.byId.get(a.parent_id) : null;
    if (a.parent_id && !root) throw new ToolError("В этой базе нет такой папки или статьи");

    const drafts = editor
      ? new Set(
          (
            await allRows<{ node_id: string }>((from, to) =>
              ctx.db
                .from("kb_drafts")
                .select("node_id")
                .eq("base_id", a.base_id)
                .order("node_id")
                .range(from, to),
            )
          ).map((d) => d.node_id),
        )
      : new Set<string>();

    const kidsOf = (id: string | null) =>
      childrenOf(index, id).filter((n) => !a.folders_only || n.kind === "folder");
    // Уровень за уровнем: предел узлов не съедается первым же разделом.
    const shown = new Set<string>();
    let frontier: (string | null)[] = [root?.id ?? null];
    for (let d = 0; d < a.depth && frontier.length > 0 && shown.size < a.max_nodes; d += 1) {
      const next: string[] = [];
      for (const parent of frontier) {
        for (const child of kidsOf(parent)) {
          if (shown.size >= a.max_nodes) break;
          shown.add(child.id);
          next.push(child.id);
        }
      }
      frontier = next;
    }
    let truncated = false;
    const view = (parent: string | null): TreeView[] =>
      kidsOf(parent)
        .filter((n) => shown.has(n.id))
        .map((n) => {
          const kids = kidsOf(n.id);
          const hidden = kids.filter((k) => !shown.has(k.id)).length;
          if (hidden > 0) truncated = true;
          return {
            id: n.id,
            kind: n.kind === "folder" ? ("folder" as const) : undefined,
            title: n.title || "Без названия",
            status: n.status === "published" ? undefined : STATUS_LABEL[n.status],
            has_draft: drafts.has(n.id) ? (true as const) : undefined,
            restricted: editor && n.access_custom ? (true as const) : undefined,
            articles_inside: hidden > 0 && !a.folders_only ? articleCount(index, n.id) : undefined,
            children: view(n.id),
            children_hidden: hidden || undefined,
          };
        });
    const nodes = view(root?.id ?? null);
    const top = kidsOf(root?.id ?? null);
    const topHidden = top.filter((n) => !shown.has(n.id)).length;
    return {
      base: { id: base.id, title: base.title, level, url: ctx.link(`/kb/${base.id}`) },
      inside: root ? { id: root.id, title: root.title, url: nodeUrl(ctx, root) } : undefined,
      total: { articles: articleCount(index, root?.id ?? null), nodes: visible.length },
      nodes,
      more_at_top: topHidden || undefined,
      truncated:
        truncated || topHidden > 0
          ? "Показано не всё: откройте нужную папку отдельно (parent_id) или увеличьте depth / max_nodes"
          : undefined,
    };
  },
});

// ================================================================ статья

async function tagsOf(ctx: ToolContext, node: Node) {
  const links = await rows<{ tag_id: string }>(
    ctx.db.from("kb_node_tags").select("tag_id").eq("node_id", node.id),
  );
  if (links.length === 0) return [];
  const tags = await rows<{ id: string; name: string }>(
    ctx.db
      .from("kb_tags")
      .select("id, name")
      .in(
        "id",
        links.map((l) => l.tag_id),
      ),
  );
  return tags.sort((x, y) => x.name.localeCompare(y.name, "ru"));
}

const get = defineTool({
  name: "kb_get",
  section: "kb",
  title: "Статья или папка базы знаний",
  description: `Статья целиком: название, путь по папкам, теги, автор, когда опубликована и обновлена, текст в
    Markdown (опубликованный — тот, что видят читатели), вложенные статьи, ссылка. Для папки — описание и что в ней
    лежит. ${PARTS_HELP} Картинки, файлы и видео статьи видны метками {{block:id …}} с подписью. Редактору
    дополнительно: статус, есть ли неопубликованные правки (draft — их текст отдаёт kb_draft_get) и свой ли список
    «Кто видит». У статьи с защитой содержимого текст читателю не передаётся (protected) — только ссылка. Чтение
    инструментом НЕ отмечает статью прочитанной сотрудником.`,
  input: {
    node_id: zNode(),
    offset: zOffset,
    max_chars: zMaxChars,
  },
  async run(a, ctx) {
    const node = await loadNodeFull(ctx, a.node_id);
    const [{ base, level }, titles, kids, tz] = await Promise.all([
      baseWithLevel(ctx, node.base_id),
      loadTitles(ctx, node.path ?? []),
      rows<Node>(
        ctx.db
          .from("kb_nodes")
          .select(NODE_COLUMNS)
          .eq("parent_id", node.id)
          .order("sort_order")
          .order("created_at"),
      ),
      ctx.timeZone(),
    ]);
    const editor = canEdit(level);
    const child = (n: Node) => ({
      id: n.id,
      kind: n.kind === "folder" ? "folder" : undefined,
      title: n.title || "Без названия",
      status: n.status === "published" ? undefined : STATUS_LABEL[n.status],
      url: nodeUrl(ctx, n),
    });
    const head = {
      id: node.id,
      kind: node.kind,
      title: node.title || "Без названия",
      base: { id: base.id, title: base.title, level },
      path: pathText(node, titles) || undefined,
      parent_id: node.parent_id,
      description: node.description,
      status: editor ? STATUS_LABEL[node.status] : undefined,
      hidden_from_readers:
        editor && node.status === "published" && !node.reader_visible
          ? "опубликовано, но папка выше не опубликована — читатели не видят"
          : undefined,
      restricted:
        editor && node.access_custom ? "свой список «Кто видит» (kb_access_get)" : undefined,
      url: nodeUrl(ctx, node),
    };
    if (node.kind === "folder") {
      return {
        ...head,
        icon: node.icon,
        updated_at: zonedIso(node.updated_at, tz),
        children: kids.map(child),
      };
    }
    const [tags, draft, favorite] = await Promise.all([
      tagsOf(ctx, node),
      editor ? loadDraftMeta(ctx, node.id) : null,
      rows<{ node_id: string }>(
        ctx.db.from("kb_favorites").select("node_id").eq("node_id", node.id),
      ),
    ]);
    const names = await kbNames(
      ctx,
      [node.base_id],
      [node.author_id, node.published_by, draft?.updated_by],
    );
    const hide = withheld(node, base, level);
    const md = hide ? "" : blocksToMarkdown(node.content);
    return {
      ...head,
      tags: tags.map((t) => (editor ? { id: t.id, name: t.name } : t.name)),
      author: person(node.author_id ?? node.published_by, names),
      published_at: zonedIso(node.published_at, tz),
      updated_at: zonedIso(node.updated_at, tz),
      favorite: favorite.length > 0 || undefined,
      content_protected: protectedOn(node, base) || undefined,
      draft: draft
        ? {
            updated_at: zonedIso(draft.updated_at, tz),
            updated_by: names[draft.updated_by ?? ""],
            note: "Есть неопубликованные правки — их текст отдаёт kb_draft_get; здесь — то, что видят читатели",
          }
        : undefined,
      not_published:
        editor && !node.published_at
          ? "Статья ещё не публиковалась: читатели её не видят, текст — в черновике (kb_draft_get)"
          : undefined,
      ...(hide ? { protected: WITHHELD_NOTE } : pageText(md, a.offset, a.max_chars)),
      children: kids.map(child),
    };
  },
});

// ================================================================ поиск

type Hit = {
  id: string;
  parent_id: string | null;
  kind: string;
  title: string;
  status: string;
  snippet: string;
  rank: number;
};

const search = defineTool({
  name: "kb_search",
  section: "kb",
  title: "Поиск по базе знаний",
  description: `Ищет статьи и папки по словам: название, текст и теги (русская морфология, начало слова; «#касса»
    находит и статьи с тегом). Без base_id — во всех базах, открытых сотруднику; folder_id — только внутри этой
    папки (на любой глубине). В ответе — название, база, путь по папкам, фрагмент текста с найденным между ** и
    ссылка; полный текст — kb_get. Лучшие совпадения — первыми. Поиск агента в аналитику «что ищут» не попадает.`,
  input: {
    query: z.string().min(2).max(200).describe("Что искать — слова или #тег"),
    base_id: zBase("Искать только в этой базе").optional(),
    folder_id: zNode("Искать только внутри этой папки или статьи").optional(),
    limit: zLimit(50, 15),
  },
  async run(a, ctx) {
    const folder = a.folder_id ? await loadNode(ctx, a.folder_id) : null;
    if (folder && a.base_id && folder.base_id !== a.base_id)
      throw new ToolError("Папка folder_id — из другой базы, чем base_id");
    const [all, levels] = await Promise.all([loadBases(ctx), loadLevels(ctx)]);
    const baseId = folder?.base_id ?? a.base_id;
    const scope = baseId ? all.filter((b) => b.id === baseId) : all;
    if (baseId && scope.length === 0)
      throw new ToolError("База знаний не найдена или закрыта сотруднику");
    const found = (
      await Promise.all(
        scope.map(async (b) => {
          const hits = await ctx.rpc<Hit[]>("kb_search", {
            p_query: a.query,
            p_base: b.id,
            p_folder: folder?.id ?? null,
            p_limit: a.limit,
          });
          return (hits ?? []).map((h) => ({ ...h, base: b }));
        }),
      )
    )
      .flat()
      .sort((x, y) => y.rank - x.rank || x.title.localeCompare(y.title, "ru"))
      .slice(0, a.limit);
    // Путь и защита содержимого — из строк дерева найденного.
    const nodes = new Map<string, Node>();
    for (const part of chunks(found.map((h) => h.id))) {
      const list = await rows<Node>(ctx.db.from("kb_nodes").select(NODE_COLUMNS).in("id", part));
      for (const n of list) nodes.set(n.id, n);
    }
    const titles = await loadTitles(
      ctx,
      [...nodes.values()].flatMap((n) => n.path ?? []),
    );
    return {
      query: a.query,
      searched: baseId ? undefined : `${scope.length} баз(ы)`,
      results: found.map((h) => {
        const node = nodes.get(h.id);
        const hidden = node ? withheld(node, h.base, levels(h.base.id)) : false;
        return {
          id: h.id,
          kind: h.kind === "folder" ? "folder" : undefined,
          title: h.title || "Без названия",
          base: scope.length > 1 ? h.base.title : undefined,
          path: node ? pathText(node, titles) || undefined : undefined,
          status: h.status === "published" ? undefined : STATUS_LABEL[h.status],
          snippet: hidden
            ? "(защита содержимого: фрагмент не показывается)"
            : h.snippet.replace(/[⟦⟧]/g, "**"),
          url: ctx.link(`/kb/${h.base.id}/${h.id}`),
        };
      }),
    };
  },
});

// ================================================================ список статей

type Tag = { id: string; base_id: string; name: string; color: string | null };

const articles = defineTool({
  name: "kb_articles",
  section: "kb",
  title: "Список статей базы знаний",
  description: `Статьи списком с фильтрами — «что обновилось недавно», «статьи с тегом», «что в папке», редактору —
    «что в черновиках» и «где есть неопубликованные правки». Без base_id — по всем базам, открытым сотруднику. По
    умолчанию — недавно обновлённые первыми. В ответе — название, база и путь, автор, когда обновлена, ссылка;
    has_more — есть ещё (offset). Поиск по словам — kb_search, вложенность — kb_tree.`,
  input: {
    base_id: zBase("Только эта база").optional(),
    folder_id: zNode("Только статьи внутри этой папки или статьи (на любой глубине)").optional(),
    tag_id: z.guid().optional().describe("Только статьи с этим тегом — id из kb_tags"),
    status: z
      .enum(["published", "draft", "archived"])
      .optional()
      .describe("Статус (редактору): опубликованные, черновики, в архиве"),
    with_draft: z
      .boolean()
      .default(false)
      .describe("Редактору: только статьи с неопубликованными правками"),
    updated_since: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "нужна дата ГГГГ-ММ-ДД")
      .optional()
      .describe("Обновлённые начиная с этой даты (в часовом поясе сотрудника) — ГГГГ-ММ-ДД"),
    sort: z
      .enum(["updated", "published", "title"])
      .default("updated")
      .describe("Порядок: по дате обновления, по дате публикации (новые первыми) или по названию"),
    limit: zLimit(100, 30),
    offset: zOffsetRows,
  },
  async run(a, ctx) {
    const folder = a.folder_id ? await loadNode(ctx, a.folder_id) : null;
    const tz = await ctx.timeZone();
    // Отбор по тегу и правкам — списком id: у этих таблиц нет связи для вложенного запроса.
    let only: string[] | null = null;
    const narrow = (ids: string[]) => {
      only = only ? only.filter((id) => ids.includes(id)) : ids;
    };
    if (a.tag_id) {
      narrow(
        (
          await allRows<{ node_id: string }>((from, to) =>
            ctx.db
              .from("kb_node_tags")
              .select("node_id")
              .eq("tag_id", a.tag_id)
              .order("node_id")
              .range(from, to),
          )
        ).map((r) => r.node_id),
      );
    }
    if (a.with_draft) {
      narrow(
        (
          await allRows<{ node_id: string }>((from, to) => {
            const q = ctx.db.from("kb_drafts").select("node_id");
            return (a.base_id ? q.eq("base_id", a.base_id) : q).order("node_id").range(from, to);
          })
        ).map((r) => r.node_id),
      );
    }
    const filtered = (ids?: string[]) => {
      let q = ctx.db.from("kb_nodes").select(NODE_COLUMNS).eq("kind", "article");
      if (a.base_id) q = q.eq("base_id", a.base_id);
      if (folder) q = q.contains("path", [folder.id]);
      if (a.status) q = q.eq("status", a.status);
      if (a.updated_since) q = q.gte("updated_at", dayStart(a.updated_since, tz));
      if (ids) q = q.in("id", ids);
      return q;
    };
    const ordered = (q: ReturnType<typeof filtered>) =>
      (a.sort === "title"
        ? q.order("title")
        : q.order(a.sort === "published" ? "published_at" : "updated_at", {
            ascending: false,
            nullsFirst: false,
          })
      ).order("id");

    let page: Node[];
    let more: boolean;
    if (only) {
      // Отобранных немного — собираем пачками и листаем в памяти.
      const list: Node[] = [];
      for (const part of chunks(only as string[])) list.push(...(await rows<Node>(filtered(part))));
      const key = (n: Node) => (a.sort === "published" ? n.published_at : n.updated_at) ?? "";
      list.sort((x, y) =>
        a.sort === "title" ? x.title.localeCompare(y.title, "ru") : key(y).localeCompare(key(x)),
      );
      page = list.slice(a.offset, a.offset + a.limit);
      more = list.length > a.offset + a.limit;
    } else {
      const got = await rows<Node>(ordered(filtered()).range(a.offset, a.offset + a.limit));
      page = got.slice(0, a.limit);
      more = got.length > a.limit;
    }
    const baseIds = [...new Set(page.map((n) => n.base_id))];
    const [all, titles, names] = await Promise.all([
      loadBases(ctx),
      loadTitles(
        ctx,
        page.flatMap((n) => n.path ?? []),
      ),
      kbNames(
        ctx,
        baseIds,
        page.map((n) => n.author_id ?? n.published_by),
      ),
    ]);
    const baseTitle = new Map(all.map((b) => [b.id, b.title]));
    return {
      articles: page.map((n) => ({
        ...nodeBrief(ctx, n, tz, {
          base: a.base_id ? undefined : baseTitle.get(n.base_id),
          path: pathText(n, titles) || undefined,
          author: names[n.author_id ?? n.published_by ?? ""],
        }),
        published_at: zonedIso(n.published_at, tz),
      })),
      has_more: more || undefined,
      next_offset: more ? a.offset + page.length : undefined,
    };
  },
});

// ================================================================ теги

const tags = defineTool({
  name: "kb_tags",
  section: "kb",
  title: "Теги базы знаний",
  description: `Теги базы с числом статей (читателю — только видимых ему статей). Теги у каждой базы свои. Статьи
    с тегом — kb_articles с tag_id. Редактору: создать и переименовать тег — kb_tag_save, поставить статье —
    kb_set_tags.`,
  input: { base_id: zBase() },
  async run(a, ctx) {
    const base = await loadBase(ctx, a.base_id);
    const [list, links] = await Promise.all([
      rows<Tag>(ctx.db.from("kb_tags").select("id, base_id, name, color").eq("base_id", a.base_id)),
      allRows<{ tag_id: string }>((from, to) =>
        ctx.db
          .from("kb_node_tags")
          .select("tag_id")
          .eq("base_id", a.base_id)
          .order("node_id")
          .order("tag_id")
          .range(from, to),
      ),
    ]);
    const counts = new Map<string, number>();
    for (const l of links) counts.set(l.tag_id, (counts.get(l.tag_id) ?? 0) + 1);
    return {
      base: base.title,
      tags: list
        .sort((x, y) => x.name.localeCompare(y.name, "ru"))
        .map((t) => ({ id: t.id, name: t.name, color: t.color, articles: counts.get(t.id) ?? 0 })),
    };
  },
});

// ================================================================ избранное и недавнее

async function briefs(
  ctx: ToolContext,
  ids: string[],
): Promise<{ nodes: Map<string, Node>; view: (n: Node) => ReturnType<typeof nodeBrief> }> {
  const nodes = new Map<string, Node>();
  for (const part of chunks(ids)) {
    const list = await rows<Node>(ctx.db.from("kb_nodes").select(NODE_COLUMNS).in("id", part));
    for (const n of list) nodes.set(n.id, n);
  }
  const [all, titles, tz] = await Promise.all([
    loadBases(ctx),
    loadTitles(
      ctx,
      [...nodes.values()].flatMap((n) => n.path ?? []),
    ),
    ctx.timeZone(),
  ]);
  const baseTitle = new Map<string, string>(all.map((b: Base) => [b.id, b.title]));
  return {
    nodes,
    view: (n) =>
      nodeBrief(ctx, n, tz, {
        base: baseTitle.get(n.base_id),
        path: pathText(n, titles) || undefined,
      }),
  };
}

const favorites = defineTool({
  name: "kb_favorites",
  section: "kb",
  title: "Избранное в базе знаний",
  description: `Статьи и папки, которые сотрудник отметил звёздочкой (его личное избранное), новые первыми. Без
    base_id — по всем базам. Добавить или убрать — kb_favorite_set.`,
  input: { base_id: zBase("Только эта база").optional(), limit: zLimit(200, 50) },
  async run(a, ctx) {
    let q = ctx.db
      .from("kb_favorites")
      .select("node_id, base_id, created_at")
      .order("created_at", { ascending: false })
      .limit(a.limit);
    if (a.base_id) q = q.eq("base_id", a.base_id);
    const list = await rows<{ node_id: string; created_at: string }>(q);
    const { nodes, view } = await briefs(
      ctx,
      list.map((f) => f.node_id),
    );
    return {
      favorites: list
        .map((f) => nodes.get(f.node_id))
        .filter((n): n is Node => !!n)
        .map(view),
    };
  },
});

const favoriteSet = defineTool({
  name: "kb_favorite_set",
  section: "kb",
  title: "Добавить в избранное или убрать",
  description: `Ставит или снимает звёздочку сотрудника у статьи или папки — его личное избранное на главной базы.
    Другим людям ничего не видно и не приходит.`,
  write: true,
  idempotent: true,
  input: {
    node_id: zNode(),
    favorite: z.boolean().describe("true — добавить в избранное, false — убрать"),
  },
  async run(a, ctx) {
    const node = await loadNode(ctx, a.node_id);
    if (a.favorite) {
      const { error } = await ctx.db
        .from("kb_favorites")
        .upsert(
          { node_id: node.id, base_id: node.base_id, user_id: ctx.userId },
          { onConflict: "user_id,node_id", ignoreDuplicates: true },
        );
      ensure(error);
    } else {
      await rows(ctx.db.from("kb_favorites").delete().eq("node_id", node.id).select("node_id"));
    }
    return { id: node.id, title: node.title, favorite: a.favorite, url: nodeUrl(ctx, node) };
  },
});

const recent = defineTool({
  name: "kb_recently_read",
  section: "kb",
  title: "Недавно открытые статьи",
  description: `Статьи, которые сам сотрудник недавно открывал в портале («Недавно открывали» на главной базы), с
    временем последнего открытия. Чтение статей агентом сюда не попадает. Недавно обновлённые статьи — kb_articles.`,
  input: { base_id: zBase("Только эта база").optional(), limit: zLimit(50, 12) },
  async run(a, ctx) {
    let q = ctx.db
      .from("kb_reads")
      .select("node_id, last_read_at")
      .eq("user_id", ctx.userId)
      .order("last_read_at", { ascending: false })
      .limit(a.limit);
    if (a.base_id) q = q.eq("base_id", a.base_id);
    const list = await rows<{ node_id: string; last_read_at: string }>(q);
    const [{ nodes, view }, tz] = await Promise.all([
      briefs(
        ctx,
        list.map((r) => r.node_id),
      ),
      ctx.timeZone(),
    ]);
    return {
      articles: list
        .filter((r) => nodes.has(r.node_id))
        .map((r) => ({
          ...view(nodes.get(r.node_id)!),
          opened_at: zonedIso(r.last_read_at, tz),
        })),
    };
  },
});

export const KB_TOOLS: ToolDef[] = [
  bases,
  tree,
  get,
  search,
  articles,
  tags,
  favorites,
  favoriteSet,
  recent,
  // Правка, корзина, версии, «Кто видит», шаблоны, аналитика — редакторам баз.
  ...withNeeds([...KB_EDIT_TOOLS, ...KB_MANAGE_TOOLS, ...KB_REPORT_TOOLS], ["kb.edit"]),
];
