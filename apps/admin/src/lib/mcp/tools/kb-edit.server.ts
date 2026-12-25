import { z } from "zod/v4";

import { tagDiff } from "@/lib/kb/tags";

import { blocksToMarkdown, type MergeResult } from "../markdown";
import { zonedIso } from "../time";
import { defineTool, ToolError, zId, type ToolContext, type ToolDef } from "../tool";
import {
  baseWithLevel,
  canEdit,
  changed,
  allRows,
  ensure,
  hasFiles,
  kbNames,
  loadDraft,
  loadNode,
  loadNodeFull,
  MARKDOWN_HELP,
  MAX_PART_CHARS,
  mergeMarkdown,
  NODE_COLUMNS,
  nodeUrl,
  pageText,
  PARTS_HELP,
  removedSpecialBlocks,
  requireArticle,
  rows,
  STATUS_LABEL,
  withoutTemplateFiles,
  zBase,
  zMaxChars,
  zNode,
  zOffset,
  type Draft,
  type Node,
} from "./kb-shared.server";

/**
 * «База знаний» — редактору базы: папки и статьи, черновик из Markdown,
 * публикация, порядок, копия, теги. Те же действия, что у кнопок портала
 * (`components/kb/use-kb-actions.ts`, `kb-node-page.tsx`): правка дерева —
 * таблица `kb_nodes` под RLS редактора, текст — RPC `kb_save_draft` /
 * `kb_publish`. Читателю база откажет сама.
 */

const EDITOR_ONLY = "Только редактору базы (уровень edit или manage в kb_bases).";

/** Иконки разделов — ключи `KB_SECTION_ICONS` (lib/kb/icons.ts). */
const SECTION_ICONS = {
  folder: "папка (по умолчанию)",
  notebook: "блокнот",
  book: "книга",
  book2: "книга с закладкой",
  "book-bookmark": "справочник",
  academic: "обучение",
  diploma: "диплом",
  documents: "документы",
  case: "бизнес",
  money: "финансы",
  users: "команда",
  chat: "общение",
  dumbbell: "тренировки",
  "hand-heart": "сервис",
  heart: "забота",
  lightbulb: "идеи",
  target: "цели",
  rocket: "запуск",
  flag: "стандарты",
  crown: "франшиза",
  star: "звезда",
  shield: "правила",
  home: "студия",
  calendar: "расписание",
  alarm: "время, смены",
  "clipboard-check": "чек-лист",
  "clipboard-list": "регламент",
  bill: "отчёты",
  wallet: "касса",
  card: "оплата",
  ticket: "абонементы",
  tag: "цены",
  bag: "продажи",
  graph: "рост, показатели",
  phone: "звонки",
  letter: "письма",
  bell: "уведомления",
  smartphone: "приложение",
  "user-id": "сотрудники",
  gift: "подарки, акции",
  cup: "достижения",
  fire: "важное",
  map: "адреса",
  settings: "настройки",
} as const;
const ICON_KEYS = Object.keys(SECTION_ICONS) as [
  keyof typeof SECTION_ICONS,
  ...(keyof typeof SECTION_ICONS)[],
];
const ICON_HELP = `Иконка раздела (папки верхнего уровня): ${Object.entries(SECTION_ICONS)
  .map(([key, label]) => `${key} — ${label}`)
  .join(", ")}`;
const iconValue = (icon: string | null | undefined) =>
  icon === undefined ? undefined : icon === "folder" ? null : icon;

const TAG_COLORS = [
  "gray",
  "red",
  "orange",
  "yellow",
  "green",
  "teal",
  "blue",
  "purple",
  "pink",
] as const;

const zText = z.string().max(300_000);
const zDraftVersion = z
  .string()
  .max(40)
  .refine((v) => !Number.isNaN(Date.parse(v)), { message: "нужна draft_version из kb_draft_get" })
  .optional()
  .describe(
    "Версия текста, с которой вы работали, — draft_version из kb_draft_get или из прошлого ответа сохранения: защищает правки другого редактора",
  );

const sameMoment = (a: string, b: string) => Date.parse(a) === Date.parse(b);

const NOT_EDITOR =
  "Править текст статьи может только редактор базы (уровень edit или manage в kb_bases)";

/**
 * Статья, её черновик и документ, от которого идёт правка (черновик или
 * опубликованный текст). Право правки проверяется ПЕРВЫМ — до любых ответов
 * о содержимом (иначе «фрагмент не найден» подсказывал бы читателю текст
 * защищённой статьи).
 */
async function editable(ctx: ToolContext, nodeId: string) {
  const node = await loadNodeFull(ctx, nodeId);
  const { level } = await baseWithLevel(ctx, node.base_id);
  if (!canEdit(level)) throw new ToolError(NOT_EDITOR);
  if (node.kind !== "article") throw new ToolError("Это папка — текст есть только у статьи");
  const draft = await loadDraft(ctx, node.id);
  return { node, draft, previous: (draft?.content ?? node.content ?? []) as unknown[] };
}

/** Версия текста без черновика — метка опубликованной статьи. */
const publishedVersion = (node: Node) => node.published_at ?? node.updated_at;

async function draftOwner(
  ctx: ToolContext,
  node: Node,
  draft: Pick<Draft, "updated_by" | "updated_at">,
) {
  const [names, tz] = await Promise.all([
    kbNames(ctx, [node.base_id], [draft.updated_by]),
    ctx.timeZone(),
  ]);
  return `${names[draft.updated_by ?? ""] ?? "другой редактор"}, ${zonedIso(draft.updated_at, tz)}`;
}

/**
 * Версия, с которой работал агент, против нынешней. `required` — когда без
 * версии сохранять нельзя (есть что затереть).
 */
async function checkVersion(
  ctx: ToolContext,
  node: Node,
  draft: Draft | null,
  version: string | undefined,
  required: boolean,
) {
  if (draft) {
    if (!version && required) {
      throw new ToolError(
        `У статьи есть неопубликованные правки (${await draftOwner(ctx, node, draft)}). Прочитайте их kb_draft_get и передайте draft_version из ответа — иначе правки будут затёрты`,
      );
    }
    if (version && !sameMoment(version, draft.updated_at)) {
      throw new ToolError(
        `Черновик изменился после того, как вы его читали (${await draftOwner(ctx, node, draft)}). Прочитайте его заново (kb_draft_get), перенесите свои правки и сохраните с новой draft_version [kb_draft_conflict]`,
      );
    }
    return;
  }
  if (!version && required) {
    throw new ToolError(
      "Передайте draft_version из kb_draft_get: без неё можно затереть текст, который вы не читали",
    );
  }
  if (version && !sameMoment(version, publishedVersion(node))) {
    throw new ToolError(
      "Текст статьи изменился после того, как вы его читали: правки опубликовали, отменили или статью опубликовали заново. Перечитайте статью (kb_draft_get) и повторите с новой draft_version [kb_draft_conflict]",
    );
  }
}

/** Сохранить документ черновиком; конфликт версий база объяснит сама (kb_draft_conflict). */
async function saveDraft(ctx: ToolContext, node: Node, doc: unknown[], draft: Draft | null) {
  return ctx.rpc<string>("kb_save_draft", {
    p_node: node.id,
    p_content: doc,
    p_expected: draft?.updated_at ?? null,
  });
}

function savedView(
  ctx: ToolContext,
  node: Node,
  version: string,
  previous: unknown[],
  merged: MergeResult,
) {
  const removed = removedSpecialBlocks(previous, merged.blocks);
  return {
    id: node.id,
    title: node.title,
    draft_version: version,
    chars: blocksToMarkdown(merged.blocks).length,
    removed_blocks: removed.length
      ? {
          blocks: removed,
          warning:
            "Этих картинок, файлов или блоков в новом тексте нет — они удалены из черновика. Если это не задумано, верните их метки {{block:id}} и сохраните снова (прежний текст — kb_get или kb_revisions)",
        }
      : undefined,
    lost_formatting: merged.lostFormatting.length
      ? {
          blocks: merged.lostFormatting.slice(0, 30),
          warning:
            "У этих изменённых блоков не удалось сохранить оформление, которого нет в Markdown (цвет, подчёркивание, ширины и объединённые ячейки таблицы) — сотруднику стоит проверить их в портале",
        }
      : undefined,
    warnings: merged.warnings,
    note:
      node.status === "published"
        ? "Сохранено черновиком: читатели видят прежний текст, пока правки не опубликованы (kb_publish)"
        : "Сохранено черновиком: статья не опубликована, читатели её не видят (kb_publish)",
    url: nodeUrl(ctx, node),
  };
}

// ================================================================ создать и изменить

const create = defineTool({
  name: "kb_create",
  section: "kb",
  title: "Создать статью или папку",
  description: `Создаёт статью или папку в базе знаний. ${EDITOR_ONLY} Место: parent_id — внутри папки (или внутри
    статьи — вложенная статья; папку в статью вложить нельзя), без него — на верхнем уровне базы base_id (папка
    верхнего уровня — раздел). Встаёт последней; порядок — kb_move. Папка видна сразу (пустую читатели не видят).
    Статья создаётся ЧЕРНОВИКОМ: text сохраняется как черновик, читатели увидят статью только после kb_publish.
    template_id — взять текст шаблона (kb_templates) вместо text; картинки и файлы шаблона не копируются — на их
    месте остаётся пометка. Если узел создан, а текст или теги не сохранились, в ответе partial = true и id.
    ${MARKDOWN_HELP} Возвращает id и ссылку.`,
  write: true,
  input: {
    kind: z.enum(["article", "folder"]).describe("Статья или папка"),
    title: z.string().min(1).max(200).describe("Название"),
    base_id: zBase("База — обязательна, если нет parent_id").optional(),
    parent_id: zNode("Папка или статья, внутри которой создать").optional(),
    description: z
      .string()
      .max(1000)
      .optional()
      .describe("Короткое описание (под названием папки, в списках)"),
    icon: z.enum(ICON_KEYS).optional().describe(`${ICON_HELP}. Только для папки`),
    text: zText.optional().describe("Текст статьи — Markdown"),
    template_id: zId("Шаблон статьи — id из kb_templates").optional(),
    tag_ids: z.array(zId("id тега из kb_tags")).max(10).optional().describe("Теги статьи (до 10)"),
  },
  async run(a, ctx) {
    if (!a.base_id && !a.parent_id) throw new ToolError("Укажите base_id или parent_id");
    if (a.kind === "folder" && (a.text || a.template_id || a.tag_ids?.length))
      throw new ToolError("Текст, шаблон и теги — только у статьи");
    if (a.text && a.template_id) throw new ToolError("Укажите text или template_id, не оба");
    const parent = a.parent_id ? await loadNode(ctx, a.parent_id) : null;
    if (parent && a.base_id && parent.base_id !== a.base_id)
      throw new ToolError("parent_id — из другой базы, чем base_id");
    const baseId = parent?.base_id ?? a.base_id!;
    const [node] = await rows<Node>(
      ctx.db
        .from("kb_nodes")
        .insert({
          base_id: baseId,
          parent_id: parent?.id ?? null,
          kind: a.kind,
          title: a.title.trim(),
          description: a.description?.trim() ?? "",
          icon: a.kind === "folder" ? (iconValue(a.icon) ?? null) : null,
          // Как в портале: папка видна сразу, статья — черновик до публикации.
          status: a.kind === "folder" ? "published" : "draft",
        })
        .select(NODE_COLUMNS),
    );
    if (!node) throw new ToolError("Не удалось создать — нет права на правку этой базы знаний");

    const warnings: string[] = [];
    let partial = false;
    if (a.tag_ids?.length) {
      const { error } = await ctx.db
        .from("kb_node_tags")
        .insert(a.tag_ids.map((tag_id) => ({ node_id: node.id, tag_id, base_id: baseId })));
      if (error) {
        partial = true;
        warnings.push(`Теги не сохранились (kb_set_tags): ${error.message}`);
      }
    }
    let draftVersion: string | undefined;
    if (a.kind === "article" && (a.text || a.template_id)) {
      try {
        let doc: unknown[];
        if (a.template_id) {
          const [template] = await rows<{ content: unknown[] }>(
            ctx.db.from("kb_templates").select("content").eq("id", a.template_id),
          );
          if (!template) throw new ToolError("Шаблон не найден");
          const cleaned = withoutTemplateFiles(template.content ?? []);
          doc = cleaned.doc;
          if (cleaned.replaced > 0)
            warnings.push(
              `В шаблоне есть картинки или файлы (${cleaned.replaced}): агент их не копирует, на их месте в статье — пометка «загрузите в портале». Чтобы статья получила файлы шаблона, создайте её кнопкой «Статья по шаблону» в портале`,
            );
        } else {
          const merged = mergeMarkdown(a.text!, []);
          doc = merged.blocks;
          warnings.push(...merged.warnings);
        }
        draftVersion = await saveDraft(ctx, node, doc, null);
      } catch (e) {
        partial = true;
        warnings.push(
          `Статья создана, но текст НЕ сохранился: ${e instanceof Error ? e.message : String(e)}. Не создавайте её заново — сохраните текст в эту (kb_draft_save с node_id = id)`,
        );
      }
    }
    return {
      id: node.id,
      kind: node.kind,
      title: node.title,
      status: STATUS_LABEL[node.status],
      draft_version: draftVersion,
      partial: partial || undefined,
      note:
        node.kind === "article"
          ? "Статья — черновик: читатели увидят её после kb_publish"
          : undefined,
      warnings,
      url: nodeUrl(ctx, node),
    };
  },
});

const update = defineTool({
  name: "kb_update",
  section: "kb",
  title: "Изменить название и настройки статьи или папки",
  description: `Меняет название, описание и настройки статьи или папки. ${EDITOR_ONLY} Передавайте только то, что
    меняется. Название и описание меняются сразу и у читателей (без публикации). Текст статьи здесь не меняется —
    kb_draft_save. Настройки статьи: author_id — автор в шапке (null — тот, кто опубликовал), feedback_enabled —
    «Была ли статья полезной?» в конце, pager_enabled — «Назад / Дальше» в конце, protect — защита содержимого
    (читатели не могут скопировать текст, поверх — водяной знак; агент читателя текст не получает): inherit — как
    в настройках базы, on — включена, off — выключена. Статус — kb_set_status, место — kb_move, теги —
    kb_set_tags, кто видит — kb_access_set.`,
  write: true,
  idempotent: true,
  input: {
    node_id: zNode(),
    title: z.string().min(1).max(200).optional().describe("Новое название"),
    description: z.string().max(1000).optional().describe("Новое описание; пустая строка — убрать"),
    icon: z.enum(ICON_KEYS).optional().describe(`${ICON_HELP}. Только для папки`),
    author_id: zId("Автор статьи — id человека из people_find")
      .nullable()
      .optional()
      .describe("Автор статьи (id из people_find); null — автором считается тот, кто опубликовал"),
    feedback_enabled: z.boolean().optional().describe("Оценка статьи в её конце"),
    pager_enabled: z.boolean().optional().describe("«Назад / Дальше» в конце статьи"),
    protect: z.enum(["inherit", "on", "off"]).optional().describe("Защита содержимого статьи"),
  },
  async run(a, ctx) {
    const node = await loadNode(ctx, a.node_id);
    const articleOnly = [
      a.author_id !== undefined && "author_id",
      a.feedback_enabled !== undefined && "feedback_enabled",
      a.pager_enabled !== undefined && "pager_enabled",
      a.protect !== undefined && "protect",
    ].filter(Boolean);
    if (node.kind === "folder" && articleOnly.length > 0)
      throw new ToolError(`Это папка, а ${articleOnly.join(", ")} — настройки статьи`);
    if (node.kind === "article" && a.icon !== undefined)
      throw new ToolError("Иконка есть только у папки");
    const patch: Record<string, unknown> = {};
    if (a.title !== undefined) patch.title = a.title.trim();
    if (a.description !== undefined) patch.description = a.description.trim();
    if (a.icon !== undefined) patch.icon = iconValue(a.icon);
    if (a.author_id !== undefined) patch.author_id = a.author_id;
    if (a.feedback_enabled !== undefined) patch.feedback_enabled = a.feedback_enabled;
    if (a.pager_enabled !== undefined) patch.pager_enabled = a.pager_enabled;
    if (a.protect !== undefined) patch.protect = a.protect;
    if (Object.keys(patch).length === 0)
      throw new ToolError("Не передано ни одного поля для изменения");
    const [next] = await changed<Node>(
      ctx.db.from("kb_nodes").update(patch).eq("id", node.id).select(NODE_COLUMNS),
    );
    const names = await kbNames(ctx, [next.base_id], [next.author_id]);
    return {
      id: next.id,
      kind: next.kind,
      title: next.title,
      description: next.description,
      icon: next.kind === "folder" ? (next.icon ?? "folder") : undefined,
      author: next.author_id ? names[next.author_id] : undefined,
      feedback_enabled: next.kind === "article" ? next.feedback_enabled : undefined,
      pager_enabled: next.kind === "article" ? next.pager_enabled : undefined,
      protect: next.kind === "article" ? next.protect : undefined,
      url: nodeUrl(ctx, next),
    };
  },
});

const setStatus = defineTool({
  name: "kb_set_status",
  section: "kb",
  title: "Снять с публикации, в архив, вернуть",
  description: `Меняет статус статьи или папки. ${EDITOR_ONLY} unpublish — снять с публикации (станет черновиком,
    читатели перестанут видеть; у папки — и всё, что в ней); archive — в архив (читатели не видят, из «Назад /
    Дальше» убирается); unarchive — вернуть из архива (папка снова опубликована, статья — черновиком: чтобы
    показать читателям, kb_publish); publish_folder — опубликовать папку-черновик. Статью публикует kb_publish.
    Удалить — kb_trash.`,
  write: true,
  destructive: true,
  idempotent: true,
  input: {
    node_id: zNode(),
    action: z.enum(["unpublish", "archive", "unarchive", "publish_folder"]).describe("Что сделать"),
  },
  async run(a, ctx) {
    const node = await loadNode(ctx, a.node_id);
    if (a.action === "publish_folder" && node.kind !== "folder")
      throw new ToolError("Статью публикует kb_publish");
    if (a.action === "unarchive" && node.status !== "archived")
      throw new ToolError("Это не в архиве");
    const status =
      a.action === "archive"
        ? "archived"
        : a.action === "unpublish"
          ? "draft"
          : a.action === "publish_folder" || node.kind === "folder"
            ? "published"
            : "draft";
    const [next] = await changed<Node>(
      ctx.db.from("kb_nodes").update({ status }).eq("id", node.id).select(NODE_COLUMNS),
    );
    return {
      id: next.id,
      kind: next.kind,
      title: next.title,
      status: STATUS_LABEL[next.status],
      visible_to_readers: next.reader_visible,
      url: nodeUrl(ctx, next),
    };
  },
});

// ================================================================ черновик

const draftGet = defineTool({
  name: "kb_draft_get",
  section: "kb",
  title: "Черновик статьи",
  description: `Текст статьи для правки в Markdown: черновик неопубликованных правок, а если его нет — опубликованный
    текст (has_draft = false). ${EDITOR_ONLY} В ответе draft_version — версия текста: передайте её в kb_draft_save,
    kb_draft_edit или kb_publish, чтобы не затереть правки другого редактора. Кто и когда правил черновик —
    updated_by, updated_at. ${PARTS_HELP} Статью длиннее одной части правьте kb_draft_edit (kb_draft_save её не
    примет).`,
  input: { node_id: zNode("Статья"), offset: zOffset, max_chars: zMaxChars },
  async run(a, ctx) {
    const { node, draft, previous } = await editable(ctx, a.node_id);
    const [names, tz] = await Promise.all([
      kbNames(ctx, [node.base_id], [draft?.updated_by]),
      ctx.timeZone(),
    ]);
    return {
      id: node.id,
      title: node.title,
      status: STATUS_LABEL[node.status],
      has_draft: !!draft,
      draft_version: draft?.updated_at ?? publishedVersion(node),
      updated_by: draft ? names[draft.updated_by ?? ""] : undefined,
      updated_at: draft ? zonedIso(draft.updated_at, tz) : undefined,
      source: draft ? "черновик правок" : "опубликованный текст (черновика нет)",
      ...pageText(blocksToMarkdown(previous), a.offset, a.max_chars),
      url: nodeUrl(ctx, node),
    };
  },
});

const draftSave = defineTool({
  name: "kb_draft_save",
  section: "kb",
  title: "Сохранить текст статьи черновиком",
  description: `Заменяет текст статьи целиком — сохраняет его ЧЕРНОВИКОМ. ${EDITOR_ONLY} Читатели видят прежний
    опубликованный текст, пока правки не опубликованы (kb_publish). Чтобы дополнить или поправить статью, возьмите
    текущий текст из kb_draft_get, измените и верните целиком. ${MARKDOWN_HELP} Блоки, которые вы не меняли,
    сохраняют оформление (цвет, выравнивание, ширину колонок таблицы). Если у статьи уже есть текст, обязателен
    draft_version из kb_draft_get: версия устарела (текст правил другой редактор) — будет отказ, прочитайте заново.
    Статью длиннее ${MAX_PART_CHARS} знаков (не помещается в одну часть kb_draft_get) инструмент не принимает —
    правьте её kb_draft_edit. В ответе — новая draft_version, removed_blocks (из текста пропали картинки или файлы)
    и lost_formatting (у изменённых блоков потеряно оформление).`,
  write: true,
  destructive: true,
  input: {
    node_id: zNode("Статья"),
    text: zText.describe("Новый текст статьи целиком — Markdown"),
    draft_version: zDraftVersion,
  },
  async run(a, ctx) {
    const { node, draft, previous } = await editable(ctx, a.node_id);
    await checkVersion(ctx, node, draft, a.draft_version, previous.length > 0);
    const current = blocksToMarkdown(previous);
    if (current.length > MAX_PART_CHARS) {
      throw new ToolError(
        `Статья длинная (${current.length} знаков — больше одной части kb_draft_get): замена целиком рискует потерять текст на стыках частей. Правьте её по местам — kb_draft_edit (замены фрагментов и append). Ничего не сохранено`,
      );
    }
    const merged = mergeMarkdown(a.text, previous);
    const version = await saveDraft(ctx, node, merged.blocks, draft);
    return savedView(ctx, node, version, previous, merged);
  },
});

const draftEdit = defineTool({
  name: "kb_draft_edit",
  section: "kb",
  title: "Точечно поправить текст статьи",
  description: `Правит часть текста статьи, не пересылая её целиком: заменяет фрагменты и/или дописывает в конец;
    результат сохраняется ЧЕРНОВИКОМ (читатели увидят после kb_publish). ${EDITOR_ONLY} Правка идёт от текущего
    черновика, а если его нет — от опубликованного текста. find — точный фрагмент Markdown, как его отдаёт
    kb_draft_get (с теми же символами разметки); он должен встречаться в тексте ровно один раз — иначе добавьте
    соседние слова. replace — на что заменить (пустая строка — удалить). Остальной текст, картинки и файлы не
    затрагиваются. Если у статьи есть черновик, который последним правил другой редактор, обязателен draft_version
    из kb_draft_get. ${MARKDOWN_HELP}`,
  write: true,
  input: {
    node_id: zNode("Статья"),
    edits: z
      .array(
        z.object({
          find: z
            .string()
            .min(1)
            .max(20_000)
            .describe("Точный фрагмент текущего текста (Markdown)"),
          replace: z.string().max(100_000).describe("Новый текст вместо него (Markdown)"),
        }),
      )
      .max(50)
      .default([])
      .describe("Замены — применяются по порядку"),
    append: z.string().max(100_000).optional().describe("Дописать в конец статьи — Markdown"),
    draft_version: zDraftVersion,
  },
  async run(a, ctx) {
    if (a.edits.length === 0 && !a.append?.trim())
      throw new ToolError("Не передано ни одной правки: нужен edits или append");
    const { node, draft, previous } = await editable(ctx, a.node_id);
    const foreign = !!draft && draft.updated_by !== ctx.userId;
    await checkVersion(ctx, node, draft, a.draft_version, foreign);
    let md = blocksToMarkdown(previous);
    a.edits.forEach((edit, i) => {
      const count = md.split(edit.find).length - 1;
      const label = `Правка ${i + 1}: фрагмент «${edit.find.slice(0, 60)}${edit.find.length > 60 ? "…" : ""}»`;
      if (count === 0)
        throw new ToolError(
          `${label} не найден в тексте. Возьмите точный текст из kb_draft_get (с символами разметки). Ничего не сохранено`,
        );
      if (count > 1)
        throw new ToolError(
          `${label} встречается ${count} раза — добавьте соседние слова, чтобы он был один. Ничего не сохранено`,
        );
      md = md.replace(edit.find, () => edit.replace);
    });
    if (a.append?.trim()) md = `${md}\n\n${a.append.trim()}`;
    const merged = mergeMarkdown(md, previous);
    const version = await saveDraft(ctx, node, merged.blocks, draft);
    return {
      ...savedView(ctx, node, version, previous, merged),
      over_draft:
        foreign && draft
          ? `Правка легла поверх черновика другого редактора (${await draftOwner(ctx, node, draft)})`
          : undefined,
    };
  },
});

const draftDiscard = defineTool({
  name: "kb_draft_discard",
  section: "kb",
  title: "Отменить черновик правок",
  description: `Удаляет черновик неопубликованных правок статьи — безвозвратно. ${EDITOR_ONLY} Опубликованная
    статья остаётся такой, как её видят читатели; у статьи, которую ещё не публиковали, пропадёт весь текст.`,
  write: true,
  destructive: true,
  input: { node_id: zNode("Статья") },
  async run(a, ctx) {
    const node = await requireArticle(ctx, a.node_id);
    const gone = await rows<{ node_id: string }>(
      ctx.db.from("kb_drafts").delete().eq("node_id", node.id).select("node_id"),
    );
    if (gone.length === 0)
      throw new ToolError("У статьи нет черновика правок (или нет права на правку этой базы)");
    return {
      id: node.id,
      title: node.title,
      discarded: true,
      status: STATUS_LABEL[node.status],
      url: nodeUrl(ctx, node),
    };
  },
});

const publish = defineTool({
  name: "kb_publish",
  section: "kb",
  title: "Опубликовать статью",
  description: `Публикует статью: текст черновика становится опубликованным, и статью СРАЗУ видят читатели — все,
    кому открыта база или раздел. ${EDITOR_ONLY} Прежний текст остаётся в версиях (kb_revisions), черновик
    исчезает. У тех, кто читал статью раньше, она станет «прочитана прежняя версия». Статья внутри
    неопубликованной папки читателям не видна, пока не опубликована папка. Если черновик последним правил другой
    редактор, обязателен draft_version из kb_draft_get (вы публикуете и его правки — прочитайте их). Уже
    опубликованную статью без новых правок и пустую статью опубликовать нельзя. Публикуйте, когда сотрудник явно
    попросил опубликовать.`,
  write: true,
  destructive: true,
  input: { node_id: zNode("Статья"), draft_version: zDraftVersion },
  async run(a, ctx) {
    const { node, draft, previous } = await editable(ctx, a.node_id);
    if (!draft && node.status === "published") {
      throw new ToolError(
        "У статьи нет неопубликованных правок — она уже опубликована в этом виде. Повторная публикация сбросила бы «прочитано» у всех читателей",
      );
    }
    if (blocksToMarkdown(previous, { verify: false }).trim() === "") {
      throw new ToolError(
        "В статье нет текста — публиковать нечего. Сначала сохраните текст (kb_draft_save)",
      );
    }
    const foreign = !!draft && draft.updated_by !== ctx.userId;
    await checkVersion(ctx, node, draft, a.draft_version, foreign);
    const owner = foreign && draft ? await draftOwner(ctx, node, draft) : null;
    const at = await ctx.rpc<string>("kb_publish", { p_node: node.id });
    const [next, tz] = await Promise.all([loadNode(ctx, node.id), ctx.timeZone()]);
    return {
      id: next.id,
      title: next.title,
      status: STATUS_LABEL[next.status],
      published_at: zonedIso(at, tz),
      published_draft_of: owner
        ? `Опубликованы правки, которые последним вносил другой редактор: ${owner}`
        : undefined,
      visible_to_readers: next.reader_visible,
      note: next.reader_visible
        ? undefined
        : "Статья опубликована, но папка выше не опубликована — читатели её пока не видят",
      url: nodeUrl(ctx, next),
    };
  },
});

// ================================================================ место в дереве

const move = defineTool({
  name: "kb_move",
  section: "kb",
  title: "Переместить статью или папку",
  description: `Переносит статью или папку в другую папку и / или меняет порядок среди соседей. ${EDITOR_ONLY}
    after_id — поставить сразу после этого узла (в его же папку). Иначе parent_id — в какую папку (или статью —
    станет вложенной) перенести: null — на верхний уровень базы, без параметра — остаться в своей папке; first =
    true — встать первой, иначе — последней. Папку внутрь статьи и узел внутрь самого себя вложить нельзя;
    переносить можно только в пределах своей базы. Вместе с узлом переезжает всё его содержимое.`,
  write: true,
  idempotent: true,
  input: {
    node_id: zNode("Что переносим"),
    parent_id: zNode("Куда: папка или статья")
      .nullable()
      .optional()
      .describe("Куда: папка или статья; null — на верхний уровень базы"),
    after_id: zNode("Поставить сразу после этого узла").optional(),
    first: z.boolean().default(false).describe("Встать первой в папке (без after_id)"),
  },
  async run(a, ctx) {
    if (a.after_id === undefined && a.parent_id === undefined && !a.first)
      throw new ToolError("Укажите, куда: after_id, parent_id или first");
    if (a.after_id === a.node_id) throw new ToolError("after_id совпадает с node_id");
    const node = await loadNode(ctx, a.node_id);
    const after = a.after_id ? await loadNode(ctx, a.after_id) : null;
    const parentId = after
      ? after.parent_id
      : a.parent_id === undefined
        ? node.parent_id
        : a.parent_id;
    if (after && after.base_id !== node.base_id)
      throw new ToolError("after_id — из другой базы: переносить можно только внутри своей базы");
    const siblings = (
      await allRows<{ id: string }>((from, to) => {
        const query = ctx.db.from("kb_nodes").select("id").eq("base_id", node.base_id);
        return (parentId ? query.eq("parent_id", parentId) : query.is("parent_id", null))
          .order("sort_order")
          .order("created_at")
          .order("id")
          .range(from, to);
      })
    )
      .map((s) => s.id)
      .filter((id) => id !== node.id);
    const index = after ? siblings.indexOf(after.id) + 1 : a.first ? 0 : siblings.length;
    await ctx.rpc("kb_move_node", { p_node: node.id, p_parent: parentId, p_index: index });
    const next = await loadNode(ctx, node.id);
    const parent = next.parent_id ? await loadNode(ctx, next.parent_id) : null;
    return {
      id: next.id,
      title: next.title,
      parent: parent ? { id: parent.id, title: parent.title } : "верхний уровень базы",
      position: index + 1,
      visible_to_readers: next.reader_visible,
      url: nodeUrl(ctx, next),
    };
  },
});

const copy = defineTool({
  name: "kb_copy",
  section: "kb",
  title: "Сделать копию статьи",
  description: `Создаёт копию статьи — черновиком «Название (копия)» сразу под оригиналом, с его текстом (с
    неопубликованными правками, если они есть), тегами, настройками и списком «Кто видит». ${EDITOR_ONLY}
    Картинки и файлы НЕ копируются: копия ссылается на файлы оригинала и потеряет их, если оригинал удалят
    навсегда, — для статьи с файлами лучше «Сделать копию» в портале. Папку скопировать нельзя.`,
  write: true,
  input: { node_id: zNode("Статья") },
  async run(a, ctx) {
    const node = await requireArticle(ctx, a.node_id);
    const copyId = await ctx.rpc<string>("kb_copy_node", { p_node: node.id });
    const warnings: string[] = [];
    // Теги — как у оригинала (как делает портал).
    const tagIds = (
      await rows<{ tag_id: string }>(
        ctx.db.from("kb_node_tags").select("tag_id").eq("node_id", node.id),
      )
    ).map((r) => r.tag_id);
    if (tagIds.length) {
      const { error } = await ctx.db
        .from("kb_node_tags")
        .insert(tagIds.map((tag_id) => ({ node_id: copyId, tag_id, base_id: node.base_id })));
      if (error) warnings.push(`Теги не скопировались: ${error.message}`);
    }
    const [made, draft] = await Promise.all([loadNode(ctx, copyId), loadDraft(ctx, copyId)]);
    if (draft && hasFiles(draft.content))
      warnings.push(
        "В статье есть картинки или файлы: копия ссылается на файлы оригинала. Если оригинал удалят навсегда, в копии они пропадут — загрузите их в копию заново в портале",
      );
    return {
      id: made.id,
      title: made.title,
      status: STATUS_LABEL[made.status],
      draft_version: draft?.updated_at,
      warnings,
      url: nodeUrl(ctx, made),
    };
  },
});

// ================================================================ теги

type TagRow = { id: string; base_id: string; name: string; color: string | null };

const tagSave = defineTool({
  name: "kb_tag_save",
  section: "kb",
  title: "Создать или изменить тег",
  description: `Создаёт тег базы (base_id и name) или меняет название и цвет существующего (tag_id). ${EDITOR_ONLY}
    Теги у каждой базы свои; «#» в начале и лишние пробелы срезаются, до 40 знаков, второй тег с тем же названием
    (без учёта регистра) завести нельзя. Переименование сразу видно у всех статей с тегом. Поставить тег статье —
    kb_set_tags.`,
  write: true,
  input: {
    tag_id: zId("Тег для изменения — id из kb_tags; без него создаётся новый").optional(),
    base_id: zBase("База нового тега").optional(),
    name: z.string().min(1).max(60).optional().describe("Название тега"),
    color: z.enum(TAG_COLORS).optional().describe("Цвет плашки тега"),
  },
  async run(a, ctx) {
    let tag: TagRow;
    if (a.tag_id) {
      const patch: Record<string, unknown> = {};
      if (a.name !== undefined) patch.name = a.name;
      if (a.color !== undefined) patch.color = a.color;
      if (Object.keys(patch).length === 0) throw new ToolError("Укажите name или color");
      [tag] = await changed<TagRow>(
        ctx.db.from("kb_tags").update(patch).eq("id", a.tag_id).select("id, base_id, name, color"),
        "тегов этой базы",
      );
    } else {
      if (!a.base_id || !a.name) throw new ToolError("Для нового тега нужны base_id и name");
      const made = await rows<TagRow>(
        ctx.db
          .from("kb_tags")
          .insert({ base_id: a.base_id, name: a.name, color: a.color ?? "gray" })
          .select("id, base_id, name, color"),
      );
      if (!made[0]) throw new ToolError("Не удалось создать тег — нет права на правку этой базы");
      tag = made[0];
    }
    return { id: tag.id, name: tag.name, color: tag.color, base_id: tag.base_id };
  },
});

const tagDelete = defineTool({
  name: "kb_tag_delete",
  section: "kb",
  title: "Удалить тег",
  description: `Удаляет тег базы безвозвратно — он снимается со всех статей. ${EDITOR_ONLY} Сами статьи не
    меняются.`,
  write: true,
  destructive: true,
  input: { tag_id: zId("Тег — id из kb_tags") },
  async run(a, ctx) {
    const { count: used } = await ctx.db
      .from("kb_node_tags")
      .select("node_id", { count: "exact", head: true })
      .eq("tag_id", a.tag_id);
    const [gone] = await changed<{ id: string; name: string }>(
      ctx.db.from("kb_tags").delete().eq("id", a.tag_id).select("id, name"),
      "тегов этой базы",
    );
    return { deleted: gone.name, removed_from_articles: used ?? undefined };
  },
});

const setTags = defineTool({
  name: "kb_set_tags",
  section: "kb",
  title: "Поставить теги статье",
  description: `Задаёт теги статьи — список целиком: недостающие добавятся, лишние снимутся (пустой список — снять
    все). ${EDITOR_ONLY} До 10 тегов, только теги той же базы (id — kb_tags; нового тега нет — сначала
    kb_tag_save). Меняется сразу, без публикации.`,
  write: true,
  idempotent: true,
  input: {
    node_id: zNode("Статья"),
    tag_ids: z
      .array(zId("id тега из kb_tags"))
      .max(10)
      .describe("Теги статьи — все, что должны остаться"),
  },
  async run(a, ctx) {
    const node = await requireArticle(ctx, a.node_id);
    const prev = (
      await rows<{ tag_id: string }>(
        ctx.db.from("kb_node_tags").select("tag_id").eq("node_id", node.id),
      )
    ).map((r) => r.tag_id);
    const { add, remove } = tagDiff(prev, [...new Set(a.tag_ids)]);
    if (remove.length) {
      const gone = await rows<{ tag_id: string }>(
        ctx.db
          .from("kb_node_tags")
          .delete()
          .eq("node_id", node.id)
          .in("tag_id", remove)
          .select("tag_id"),
      );
      if (gone.length < remove.length) throw new ToolError("Нет права на правку этой базы знаний");
    }
    if (add.length) {
      const { error } = await ctx.db
        .from("kb_node_tags")
        .insert(add.map((tag_id) => ({ node_id: node.id, tag_id, base_id: node.base_id })));
      ensure(error);
    }
    const now = await rows<{ tag_id: string }>(
      ctx.db.from("kb_node_tags").select("tag_id").eq("node_id", node.id),
    );
    const names = now.length
      ? await rows<{ id: string; name: string }>(
          ctx.db
            .from("kb_tags")
            .select("id, name")
            .in(
              "id",
              now.map((r) => r.tag_id),
            ),
        )
      : [];
    return {
      id: node.id,
      title: node.title,
      tags: names.sort((x, y) => x.name.localeCompare(y.name, "ru")),
      added: add.length,
      removed: remove.length,
      url: nodeUrl(ctx, node),
    };
  },
});

export const KB_EDIT_TOOLS: ToolDef[] = [
  create,
  update,
  setStatus,
  draftGet,
  draftSave,
  draftEdit,
  draftDiscard,
  publish,
  move,
  copy,
  tagSave,
  tagDelete,
  setTags,
];
