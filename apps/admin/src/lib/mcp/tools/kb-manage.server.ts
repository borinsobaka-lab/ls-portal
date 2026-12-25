import { z } from "zod/v4";

import { blocksToMarkdown } from "../markdown";
import { zonedIso } from "../time";
import { defineTool, ToolError, zId, type ToolContext, type ToolDef } from "../tool";
import {
  hasFiles,
  kbNames,
  loadBase,
  loadDraftMeta,
  loadNode,
  nodeUrl,
  pageText,
  PARTS_HELP,
  requireArticle,
  rows,
  zBase,
  zMaxChars,
  zNode,
  zOffset,
} from "./kb-shared.server";

/**
 * «База знаний» — редактору базы: корзина, версии статьи, «Кто видит»,
 * шаблоны. Те же RPC и таблицы, что у страниц портала (`/kb/<база>/trash`,
 * `versions-dialog.tsx`, `access-dialog.tsx`, `/kb/<база>/templates`).
 */

const EDITOR_ONLY = "Только редактору базы (уровень edit или manage в kb_bases).";

// ================================================================ корзина

type TrashRow = {
  id: string;
  base_id: string;
  root_id: string;
  kind: string;
  title: string;
  articles_count: number;
  deleted_by: string | null;
  deleted_at: string;
  purge_after: string;
};
const TRASH_COLUMNS =
  "id, base_id, root_id, kind, title, articles_count, deleted_by, deleted_at, purge_after";

const trash = defineTool({
  name: "kb_trash",
  section: "kb",
  title: "Удалить статью или папку в корзину",
  description: `Убирает статью или папку в корзину базы — со всем вложенным (вложенные статьи, содержимое папки),
    с черновиками, версиями и отметками чтения. ${EDITOR_ONLY} Читатели перестают видеть сразу. Из корзины можно
    вернуть 30 дней (kb_trash_restore), потом удаляется навсегда вместе с файлами. Возвращает trash_id. Удаляйте,
    когда сотрудник явно попросил; скрыть без удаления — kb_set_status (archive).`,
  write: true,
  destructive: true,
  input: { node_id: zNode() },
  async run(a, ctx) {
    const node = await loadNode(ctx, a.node_id);
    const trashId = await ctx.rpc<string>("kb_trash_node", { p_node: node.id });
    const [row] = await rows<TrashRow>(
      ctx.db.from("kb_trash").select(TRASH_COLUMNS).eq("id", trashId),
    );
    const tz = await ctx.timeZone();
    return {
      trash_id: trashId,
      title: node.title,
      kind: node.kind,
      articles_inside: row?.articles_count,
      restore_until: zonedIso(row?.purge_after, tz),
      note: "В корзине: вернуть — kb_trash_restore с этим trash_id",
      url: ctx.link(`/kb/${node.base_id}/trash`),
    };
  },
});

const trashList = defineTool({
  name: "kb_trash_list",
  section: "kb",
  title: "Корзина базы знаний",
  description: `Что лежит в корзине базы: удалённые статьи и папки (со всем вложенным одной строкой), кто и когда
    удалил, до какого дня можно вернуть. ${EDITOR_ONLY} trash_id — для kb_trash_restore и kb_trash_delete.`,
  input: { base_id: zBase() },
  async run(a, ctx) {
    const base = await loadBase(ctx, a.base_id);
    const list = await rows<TrashRow>(
      ctx.db
        .from("kb_trash")
        .select(TRASH_COLUMNS)
        .eq("base_id", a.base_id)
        .order("deleted_at", { ascending: false }),
    );
    const [names, tz] = await Promise.all([
      kbNames(
        ctx,
        list.length ? [a.base_id] : [],
        list.map((r) => r.deleted_by),
      ),
      ctx.timeZone(),
    ]);
    return {
      base: base.title,
      items: list.map((r) => ({
        trash_id: r.id,
        kind: r.kind === "folder" ? "folder" : undefined,
        title: r.title || "Без названия",
        articles_inside: r.articles_count,
        deleted_by: names[r.deleted_by ?? ""],
        deleted_at: zonedIso(r.deleted_at, tz),
        restore_until: zonedIso(r.purge_after, tz),
      })),
      url: ctx.link(`/kb/${a.base_id}/trash`),
    };
  },
});

const trashRestore = defineTool({
  name: "kb_trash_restore",
  section: "kb",
  title: "Вернуть из корзины",
  description: `Возвращает статью или папку из корзины на прежнее место (нет прежней папки — на верхний уровень
    базы) со всем вложенным, прежними статусами, версиями, тегами и списком «Кто видит». ${EDITOR_ONLY}
    Опубликованное снова видно читателям.`,
  write: true,
  input: { trash_id: zId("Строка корзины — trash_id из kb_trash_list") },
  async run(a, ctx) {
    const rootId = await ctx.rpc<string>("kb_trash_restore", { p_id: a.trash_id });
    const node = await loadNode(ctx, rootId);
    return {
      id: node.id,
      kind: node.kind,
      title: node.title,
      visible_to_readers: node.reader_visible,
      url: nodeUrl(ctx, node),
    };
  },
});

const trashDelete = defineTool({
  name: "kb_trash_delete",
  section: "kb",
  title: "Удалить из корзины навсегда",
  description: `Удаляет строку корзины НАВСЕГДА: статью или папку со всем вложенным, версиями, черновиками и
    файлами — вернуть будет нельзя. ${EDITOR_ONLY} Только по явной просьбе сотрудника.`,
  write: true,
  destructive: true,
  input: { trash_id: zId("Строка корзины — trash_id из kb_trash_list") },
  async run(a, ctx) {
    const [row] = await rows<TrashRow>(
      ctx.db.from("kb_trash").select(TRASH_COLUMNS).eq("id", a.trash_id),
    );
    await ctx.rpc("kb_trash_delete", { p_id: a.trash_id });
    return { deleted_forever: row?.title ?? true, articles: row?.articles_count };
  },
});

// ================================================================ версии

type Revision = {
  id: string;
  node_id: string;
  title: string;
  published_by: string | null;
  published_at: string;
};

const revisions = defineTool({
  name: "kb_revisions",
  section: "kb",
  title: "Версии статьи",
  description: `История публикаций статьи: каждая публикация — версия (кто и когда опубликовал, название), новые
    первыми; первая в списке — то, что читатели видят сейчас. ${EDITOR_ONLY} Текст версии — kb_revision_get,
    вернуть версию — kb_revision_restore.`,
  input: { node_id: zNode("Статья") },
  async run(a, ctx) {
    const node = await requireArticle(ctx, a.node_id);
    const list = await rows<Revision>(
      ctx.db
        .from("kb_revisions")
        .select("id, node_id, title, published_by, published_at")
        .eq("node_id", node.id)
        .order("published_at", { ascending: false }),
    );
    const [names, tz] = await Promise.all([
      kbNames(
        ctx,
        list.length ? [node.base_id] : [],
        list.map((r) => r.published_by),
      ),
      ctx.timeZone(),
    ]);
    return {
      article: { id: node.id, title: node.title, url: nodeUrl(ctx, node) },
      revisions: list.map((r, i) => ({
        revision_id: r.id,
        current: i === 0 && node.status === "published" ? true : undefined,
        title: r.title,
        published_by: names[r.published_by ?? ""],
        published_at: zonedIso(r.published_at, tz),
      })),
    };
  },
});

async function loadRevision(ctx: ToolContext, id: string) {
  const [rev] = await rows<Revision & { content: unknown[] | null }>(
    ctx.db
      .from("kb_revisions")
      .select("id, node_id, title, published_by, published_at, content")
      .eq("id", id),
  );
  if (!rev) throw new ToolError("Версия не найдена или нет права на правку этой базы");
  return rev;
}

const revisionGet = defineTool({
  name: "kb_revision_get",
  section: "kb",
  title: "Текст версии статьи",
  description: `Текст статьи, каким он был в выбранной версии (Markdown) — чтобы сравнить с нынешним (kb_get) или
    найти удалённое. ${EDITOR_ONLY} ${PARTS_HELP}`,
  input: {
    revision_id: zId("Версия — revision_id из kb_revisions"),
    offset: zOffset,
    max_chars: zMaxChars,
  },
  async run(a, ctx) {
    const rev = await loadRevision(ctx, a.revision_id);
    const tz = await ctx.timeZone();
    return {
      revision_id: rev.id,
      node_id: rev.node_id,
      title: rev.title,
      published_at: zonedIso(rev.published_at, tz),
      ...pageText(blocksToMarkdown(rev.content), a.offset, a.max_chars),
    };
  },
});

const revisionRestore = defineTool({
  name: "kb_revision_restore",
  section: "kb",
  title: "Вернуть версию статьи",
  description: `Кладёт текст выбранной версии в ЧЕРНОВИК статьи (и возвращает её название, если оно было другим).
    ${EDITOR_ONLY} Читатели увидят его только после kb_publish. Если у статьи есть неопубликованные правки, они
    будут заменены — тогда нужен replace_draft = true.`,
  write: true,
  destructive: true,
  input: {
    revision_id: zId("Версия — revision_id из kb_revisions"),
    replace_draft: z
      .boolean()
      .default(false)
      .describe("Заменить имеющиеся неопубликованные правки (они пропадут)"),
  },
  async run(a, ctx) {
    const rev = await loadRevision(ctx, a.revision_id);
    const [node, draft] = await Promise.all([
      loadNode(ctx, rev.node_id),
      loadDraftMeta(ctx, rev.node_id),
    ]);
    if (draft && !a.replace_draft) {
      throw new ToolError(
        "У статьи есть неопубликованные правки — версия заменит их, и они пропадут. Если так и нужно, повторите с replace_draft = true",
      );
    }
    const version = await ctx.rpc<string>("kb_save_draft", {
      p_node: node.id,
      p_content: rev.content ?? [],
      p_expected: draft?.updated_at ?? null,
    });
    let title = node.title;
    let warning: string | undefined;
    if (rev.title && rev.title !== node.title) {
      const { data, error } = await ctx.db
        .from("kb_nodes")
        .update({ title: rev.title })
        .eq("id", node.id)
        .select("title");
      if (error || !data?.[0])
        warning = `Текст версии — в черновике, но название «${rev.title}» вернуть не удалось${error ? `: ${error.message}` : ""}; осталось «${node.title}» (kb_update)`;
      else title = (data[0] as { title: string }).title;
    }
    return {
      id: node.id,
      title,
      warning,
      draft_version: version,
      note: "Версия — в черновике: проверьте (kb_draft_get) и опубликуйте (kb_publish)",
      url: nodeUrl(ctx, node),
    };
  },
});

// ================================================================ «Кто видит»

type AccessRule = {
  subject_type: "user" | "position" | "unit" | "role";
  subject_id: string;
  unit_members: "all" | "heads";
  with_subunits: boolean;
};
type NodeAccess = {
  custom: boolean;
  source_id: string | null;
  source_title: string | null;
  viewers: number;
  rules: AccessRule[];
};

const SUBJECT_LABEL: Record<AccessRule["subject_type"], string> = {
  user: "сотрудник",
  position: "должность",
  unit: "подразделение",
  role: "роль",
};

/** Названия должностей, подразделений и ролей — как их читает окно «Кто видит» портала. */
async function subjectNames(ctx: ToolContext, rules: AccessRule[]) {
  const ids = (type: AccessRule["subject_type"]) => [
    ...new Set(rules.filter((r) => r.subject_type === type).map((r) => r.subject_id)),
  ];
  const toMap = (list: { id: string; name: string }[]): Record<string, string> =>
    Object.fromEntries(list.map((r) => [r.id, r.name]));
  const none: Record<string, string> = {};
  const [users, positions, units, roles] = await Promise.all([
    ctx.people(ids("user")),
    ids("position").length
      ? rows<{ id: string; name: string }>(
          ctx.db.from("org_positions").select("id, name").in("id", ids("position")),
        ).then(toMap)
      : none,
    ids("unit").length
      ? rows<{ id: string; name: string }>(
          ctx.db.from("org_units").select("id, name").in("id", ids("unit")),
        ).then(toMap)
      : none,
    ids("role").length
      ? rows<{ id: string; name: string }>(
          ctx.db.from("access_roles").select("id, name").in("id", ids("role")),
        ).then(toMap)
      : none,
  ]);
  const byType: Record<AccessRule["subject_type"], Record<string, string>> = {
    user: users,
    position: positions,
    unit: units,
    role: roles,
  };
  return byType;
}

async function accessView(ctx: ToolContext, nodeId: string) {
  const node = await loadNode(ctx, nodeId);
  const access = await ctx.rpc<NodeAccess>("kb_node_access_get", { p_node: node.id });
  const names = await subjectNames(ctx, access.rules ?? []);
  return {
    id: node.id,
    kind: node.kind,
    title: node.title,
    mode: access.custom ? "custom" : "inherit",
    effective: access.custom
      ? "свой список"
      : access.source_id
        ? `как у «${access.source_title || "раздел выше"}» — действует его список`
        : "как в базе — видят все, кому открыта база",
    inherited_from: access.custom
      ? undefined
      : access.source_id
        ? { id: access.source_id, title: access.source_title }
        : undefined,
    viewers: access.viewers,
    viewers_note: "сколько человек видят сейчас, без редакторов базы и администраторов баз",
    rules: (access.rules ?? []).map((r) => ({
      type: r.subject_type,
      id: r.subject_id,
      name: names[r.subject_type][r.subject_id] ?? SUBJECT_LABEL[r.subject_type],
      unit_members:
        r.subject_type === "unit"
          ? r.unit_members === "heads"
            ? "только руководители и заместители"
            : "все сотрудники"
          : undefined,
      with_subunits: r.subject_type === "unit" ? r.with_subunits : undefined,
    })),
    url: nodeUrl(ctx, node),
  };
}

const ACCESS_HELP = `«Кто видит» раздел, папку или статью: без своего списка узел видят те же, кто видит раздел
  выше, а если списков выше нет — все, кому открыта база. Свой список ЗАМЕНЯЕТ список выше (может быть и шире, и
  уже) и действует на всё вложенное без своих списков. Редакторы базы и администраторы баз видят всё всегда.`;

const accessGet = defineTool({
  name: "kb_access_get",
  section: "kb",
  title: "Кто видит раздел, папку или статью",
  description: `${ACCESS_HELP} ${EDITOR_ONLY} Отдаёт: свой ли список у узла (mode), чей список действует, сколько
    человек видят, и сам список — сотрудники, должности, подразделения, роли портала с названиями.`,
  input: { node_id: zNode() },
  async run(a, ctx) {
    return accessView(ctx, a.node_id);
  },
});

const accessSet = defineTool({
  name: "kb_access_set",
  section: "kb",
  title: "Задать, кто видит раздел, папку или статью",
  description: `${ACCESS_HELP} ${EDITOR_ONLY} mode = inherit — убрать свой список (как выше / как в базе); custom —
    свой список rules, он заменяет прежний целиком: чтобы добавить человека, возьмите список из kb_access_get и
    верните с дополнением. ВНИМАНИЕ: custom с пустым rules скрывает узел от всех читателей — видеть будут только
    редакторы; сотрудник, которого нет в списке, сразу перестаёт видеть узел и всё вложенное. id должностей,
    подразделений и ролей — kb_access_subjects, людей — people_find. Уведомлений никому не уходит.`,
  write: true,
  destructive: true,
  idempotent: true,
  input: {
    node_id: zNode(),
    mode: z
      .enum(["inherit", "custom"])
      .describe("inherit — без своего списка, custom — свой список"),
    rules: z
      .array(
        z.object({
          type: z
            .enum(["user", "position", "unit", "role"])
            .describe("Кто: сотрудник, должность, подразделение или роль портала"),
          id: zId(
            "id человека (people_find), должности, подразделения или роли (kb_access_subjects)",
          ),
          unit_members: z
            .enum(["all", "heads"])
            .default("all")
            .describe("Для подразделения: все сотрудники или только руководители и заместители"),
          with_subunits: z
            .boolean()
            .default(true)
            .describe("Для подразделения: вместе с подразделениями ниже"),
        }),
      )
      .max(200)
      .default([])
      .describe("Список для mode = custom"),
  },
  async run(a, ctx) {
    const node = await loadNode(ctx, a.node_id);
    if (a.mode === "inherit" && a.rules.length > 0)
      throw new ToolError("rules задаются только с mode = custom");
    await ctx.rpc("kb_node_access_save", {
      p_node: node.id,
      p_custom: a.mode === "custom",
      p_rules:
        a.mode === "custom"
          ? a.rules.map((r) => ({
              subject_type: r.type,
              subject_id: r.id,
              unit_members: r.type === "unit" ? r.unit_members : "all",
              with_subunits: r.type === "unit" ? r.with_subunits : true,
            }))
          : [],
    });
    return accessView(ctx, node.id);
  },
});

const accessSubjects = defineTool({
  name: "kb_access_subjects",
  section: "kb",
  title: "Должности, подразделения и роли для «Кто видит»",
  description: `Справочники для kb_access_set: должности, подразделения (деревом — parent_id) и роли портала с id.
    Людей ищите через people_find.`,
  input: {},
  async run(_a, ctx) {
    const [positions, units, roles] = await Promise.all([
      rows<{ id: string; name: string }>(
        ctx.db.from("org_positions").select("id, name").order("sort_order").order("name"),
      ),
      rows<{ id: string; parent_id: string | null; name: string }>(
        ctx.db.from("org_units").select("id, parent_id, name").order("sort_order").order("name"),
      ),
      rows<{ id: string; name: string }>(
        ctx.db
          .from("access_roles")
          .select("id, name")
          .is("personal_user_id", null)
          .order("sort_order")
          .order("name"),
      ),
    ]);
    return { positions, units, roles };
  },
});

// ================================================================ шаблоны

type Template = {
  id: string;
  title: string;
  description: string;
  updated_by: string | null;
  updated_at: string;
};

const templates = defineTool({
  name: "kb_templates",
  section: "kb",
  title: "Шаблоны статей",
  description: `Шаблоны статей — общие для всех баз заготовки текста (регламент, инструкция…). Видны редакторам
    любой базы. Текст шаблона — kb_template_get; создать статью по шаблону — kb_create с template_id.`,
  input: {},
  async run(_a, ctx) {
    const list = await rows<Template>(
      ctx.db
        .from("kb_templates")
        .select("id, title, description, updated_by, updated_at")
        .order("title"),
    );
    const [names, tz] = await Promise.all([
      ctx.people(list.map((t) => t.updated_by)),
      ctx.timeZone(),
    ]);
    return {
      templates: list.map((t) => ({
        id: t.id,
        title: t.title,
        description: t.description,
        updated_by: names[t.updated_by ?? ""],
        updated_at: zonedIso(t.updated_at, tz),
      })),
    };
  },
});

const templateGet = defineTool({
  name: "kb_template_get",
  section: "kb",
  title: "Текст шаблона статьи",
  description: `Текст шаблона в Markdown — посмотреть структуру перед созданием статьи (kb_create с template_id
    берёт его целиком; можно и написать статью по образцу через text). Видно редакторам любой базы. ${PARTS_HELP}`,
  input: { template_id: zId("Шаблон — id из kb_templates"), offset: zOffset, max_chars: zMaxChars },
  async run(a, ctx) {
    const [t] = await rows<Template & { content: unknown[] }>(
      ctx.db
        .from("kb_templates")
        .select("id, title, description, updated_by, updated_at, content")
        .eq("id", a.template_id),
    );
    if (!t) throw new ToolError("Шаблон не найден (шаблоны видят только редакторы баз)");
    return {
      id: t.id,
      title: t.title,
      description: t.description,
      has_files: hasFiles(t.content) || undefined,
      ...pageText(blocksToMarkdown(t.content), a.offset, a.max_chars),
    };
  },
});

export const KB_MANAGE_TOOLS: ToolDef[] = [
  trash,
  trashList,
  trashRestore,
  trashDelete,
  revisions,
  revisionGet,
  revisionRestore,
  accessGet,
  accessSet,
  accessSubjects,
  templates,
  templateGet,
];
