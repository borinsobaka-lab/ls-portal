import { z } from "zod/v4";

import { MEMBER_ROLE_LABEL, unitPathText, unitSubtree } from "@/lib/access/logic";
import type { Assignment, NetworkStudio, OrgUnit } from "@/lib/access/types";

import { defineTool, ToolError, zId, type ToolContext, type ToolDef } from "../tool";
import {
  answerSize,
  loadBrands,
  loadMembers,
  loadOwners,
  loadPositions,
  loadRoleNames,
  loadStudios,
  loadUnits,
  nameMap,
  PAGE_CHARS,
  person,
  rows,
  scopeView,
  STRUCTURE_RIGHTS,
  validityView,
  VIEW_RIGHTS,
} from "./manage-common.server";

/**
 * «Управление» → «Оргструктура»: подразделения с составом, должности, сеть
 * клубов (бренды, клубы, собственники). Те же RPC, что у страницы
 * `/access/structure` (`org_*`); читают — все, кому открыта страница, меняет —
 * право «Оргструктура и сеть». Правка структуры, от которой у людей
 * прибавляются права, проходит только у того, кто сам мог бы их выдать
 * (`access_structure_guard`). Удаления клуба здесь нет — оно уносит все
 * данные клуба.
 */

const zUnit = zId("id подразделения из manage_units_tree");
const zPosition = zId("id должности из manage_positions_list");
const zBrand = zId("id бренда из manage_network");
const zClub = zId("id клуба из manage_network");
const HEX = /^#[0-9a-fA-F]{6}$/;

const OWNERSHIP_LABEL: Record<string, string> = { own: "свой", franchise: "франшиза" };

/** Роли, выданные подразделениям и должностям. */
const loadGroupAssignments = (ctx: ToolContext) =>
  rows<Assignment>(
    ctx.db.from("access_assignments").select("*").neq("subject_type", "user").order("created_at"),
  );

// ================================================================ подразделения

type TreeDetail = "full" | "counts" | "names";
const TREE_NOTE: Record<TreeDetail, string | undefined> = {
  full: undefined,
  counts:
    "Дерево большое: состав показан числами. Люди подразделения — manage_units_tree с unit_id этой ветки",
  names:
    "Дерево большое: показаны только названия. Состав и роли — manage_units_tree с unit_id нужной ветки",
};

const unitsTree = defineTool({
  name: "manage_units_tree",
  section: "manage",
  title: "Оргструктура",
  description: `Подразделения деревом — вкладка «Подразделения» «Оргструктуры»: id, название, описание, состав
    (руководители, заместители, сотрудники — с id; человек может быть в нескольких подразделениях), роли, выданные
    подразделению (assignment_id, кому — всем или руководителям, «и ниже», область, срок), вложенные подразделения.
    unit_id — только эта ветка. Большое дерево отдаётся короче (note скажет, что скрыто) — тогда запрашивайте ветки.`,
  rights: VIEW_RIGHTS,
  input: {
    unit_id: zUnit.optional().describe("Показать только это подразделение и всё ниже него"),
    members: z.boolean().default(true).describe("Показывать состав подразделений"),
  },
  async run(a, ctx) {
    const [units, members, assignments, roles, studios, brands, tz] = await Promise.all([
      loadUnits(ctx),
      a.members ? loadMembers(ctx) : Promise.resolve([]),
      loadGroupAssignments(ctx),
      loadRoleNames(ctx),
      loadStudios(ctx),
      loadBrands(ctx),
      ctx.timeZone(),
    ]);
    if (a.unit_id && !units.some((u) => u.id === a.unit_id)) {
      throw new ToolError("Подразделение не найдено — id смотрите в manage_units_tree без unit_id");
    }
    const within = a.unit_id ? unitSubtree(units, a.unit_id) : null;
    const shown = within ? units.filter((u) => within.has(u.id)) : units;
    const people = await ctx.people(
      members.filter((m) => !within || within.has(m.unit_id)).map((m) => m.user_id),
    );
    const roleName = nameMap(roles, (r) => r.name);
    const scopeNames = {
      studio: nameMap(studios, (s) => s.name),
      brand: nameMap(brands, (b) => b.name),
    };
    const ids = new Set(shown.map((u) => u.id));
    // detail: full — всё; counts — состав числами; names — только дерево названий.
    const node = (u: OrgUnit, detail: TreeDetail): unknown => {
      const own = members.filter((m) => m.unit_id === u.id);
      const of = (role: string) =>
        own
          .filter((m) => m.member_role === role)
          .map((m) => person(m.user_id, people))
          .sort((x, y) => (x?.name ?? "").localeCompare(y?.name ?? "", "ru"));
      const count = (role: string) => own.filter((m) => m.member_role === role).length || undefined;
      return {
        id: u.id,
        name: u.name,
        description: detail === "names" ? undefined : u.description,
        heads: detail === "full" ? of("head") : undefined,
        deputies: detail === "full" ? of("deputy") : undefined,
        staff: detail === "full" ? of("member") : undefined,
        heads_count: detail === "counts" ? count("head") : undefined,
        deputies_count: detail === "counts" ? count("deputy") : undefined,
        staff_count: detail === "counts" ? count("member") : undefined,
        roles:
          detail === "names"
            ? undefined
            : assignments
                .filter((x) => x.subject_type === "unit" && x.unit_id === u.id)
                .map((x) => ({
                  assignment_id: x.id,
                  role: { id: x.role_id, name: roleName.get(x.role_id) ?? "роль" },
                  who: x.unit_members === "heads" ? "руководители и заместители" : "все",
                  with_subunits: x.with_subunits || undefined,
                  scope: scopeView(x, scopeNames),
                  ...validityView(x, tz),
                })),
        children: shown
          .filter((c) => c.parent_id === u.id)
          .sort((x, y) => x.sort_order - y.sort_order || x.name.localeCompare(y.name, "ru"))
          .map((c) => node(c, detail)),
      };
    };
    const top = shown
      .filter((u) => (a.unit_id ? u.id === a.unit_id : !u.parent_id || !ids.has(u.parent_id)))
      .sort((x, y) => x.sort_order - y.sort_order || x.name.localeCompare(y.name, "ru"));
    // Не помещается в ответ — отдаём короче и говорим об этом до самого дерева.
    let detail: TreeDetail = "full";
    let tree = top.map((u) => node(u, detail));
    for (const next of ["counts", "names"] as const) {
      if (answerSize(tree) <= PAGE_CHARS) break;
      detail = next;
      tree = top.map((u) => node(u, detail));
    }
    return {
      units_total: shown.length,
      path: a.unit_id ? unitPathText(units, a.unit_id) : undefined,
      note: TREE_NOTE[detail],
      url: ctx.link("/access/structure"),
      units: tree,
    };
  },
});

async function unitBrief(ctx: ToolContext, id: string) {
  const units = await loadUnits(ctx);
  const u = units.find((x) => x.id === id);
  if (!u) return { id };
  return {
    id: u.id,
    name: u.name,
    description: u.description,
    path: unitPathText(units, u.id),
    parent_id: u.parent_id,
    url: ctx.link(`/access/structure?unit=${u.id}`),
  };
}

const unitCreate = defineTool({
  name: "manage_unit_create",
  section: "manage",
  title: "Создать подразделение",
  description: `Создаёт подразделение оргструктуры: на верхнем уровне или внутри другого (parent_id). Состав добавляется
    отдельно — manage_unit_member_set. Возвращает id и путь подразделения.`,
  write: true,
  rights: STRUCTURE_RIGHTS,
  input: {
    name: z.string().min(1).max(200).describe("Название подразделения"),
    description: z.string().max(1000).optional().describe("Чем занимается подразделение"),
    parent_id: zUnit.optional().describe("Подразделение выше; без параметра — верхний уровень"),
  },
  async run(a, ctx) {
    const id = await ctx.rpc<string>("org_unit_save", {
      p: {
        id: null,
        name: a.name.trim(),
        description: a.description ?? "",
        parent_id: a.parent_id ?? null,
      },
    });
    return { created: true, ...(await unitBrief(ctx, id)) };
  },
});

const unitUpdate = defineTool({
  name: "manage_unit_update",
  section: "manage",
  title: "Изменить или перенести подразделение",
  description: `Меняет подразделение: название, описание, место в дереве (parent_id — перенести внутрь другого
    подразделения, null — на верхний уровень; внутрь самого себя и своей ветки нельзя) и порядок среди соседей.
    Передавайте только то, что меняется. Перенос меняет права людей, если роли выданы подразделениям выше «и ниже», —
    они пересчитываются сразу.`,
  write: true,
  destructive: true,
  idempotent: true,
  rights: STRUCTURE_RIGHTS,
  input: {
    unit_id: zUnit,
    name: z.string().min(1).max(200).optional().describe("Новое название"),
    description: z.string().max(1000).optional().describe("Новое описание; пустая строка — убрать"),
    parent_id: zUnit
      .nullable()
      .optional()
      .describe("Куда перенести: id подразделения выше; null — на верхний уровень"),
    sort_order: z
      .number()
      .int()
      .min(0)
      .max(100000)
      .optional()
      .describe("Порядок среди соседей: меньше — выше"),
  },
  async run(a, ctx) {
    const p: Record<string, unknown> = { id: a.unit_id };
    if (a.name !== undefined) p.name = a.name.trim();
    if (a.description !== undefined) p.description = a.description;
    if (a.parent_id !== undefined) p.parent_id = a.parent_id;
    if (a.sort_order !== undefined) p.sort_order = a.sort_order;
    if (Object.keys(p).length === 1) throw new ToolError("Не передано ни одного поля для правки");
    await ctx.rpc("org_unit_save", { p });
    return { updated: true, ...(await unitBrief(ctx, a.unit_id)) };
  },
});

const unitDelete = defineTool({
  name: "manage_unit_delete",
  section: "manage",
  title: "Удалить подразделение",
  description: `Удаляет подразделение навсегда: его состав и роли, выданные подразделению, снимаются — люди теряют
    права, полученные через него. Подразделение с вложенными удалить нельзя — сначала перенесите или удалите их.
    Вместе с ним уходят назначения курсов «Академии» подразделению, его доступ к календарям, источники участников
    чатов, цели «Кому можно» и шаблонов задач.`,
  write: true,
  destructive: true,
  rights: STRUCTURE_RIGHTS,
  input: { unit_id: zUnit },
  async run(a, ctx) {
    const view = await unitBrief(ctx, a.unit_id);
    if (!("name" in view)) throw new ToolError("Подразделение не найдено");
    await ctx.rpc("org_unit_delete", { p_id: a.unit_id });
    return { deleted: true, unit: { id: view.id, name: view.name, path: view.path } };
  },
});

const memberSet = defineTool({
  name: "manage_unit_member_set",
  section: "manage",
  title: "Добавить в подразделение",
  description: `Добавляет человека в подразделение или меняет его роль в нём: head — руководитель, deputy —
    заместитель, member — сотрудник. Человек может состоять в нескольких подразделениях, руководителей может быть
    несколько. Он сразу получает роли, выданные подразделению (и подразделениям выше «и ниже»). Если от этого у
    человека прибавятся права, которых сотрудник сам выдать не может, база откажет. Себя руководителем или
    заместителем назначает только суперадминистратор.`,
  write: true,
  destructive: true,
  idempotent: true,
  rights: STRUCTURE_RIGHTS,
  input: {
    unit_id: zUnit,
    user_id: zId("id человека из manage_users_list или people_find"),
    role: z
      .enum(["head", "deputy", "member"])
      .default("member")
      .describe("head — руководитель, deputy — заместитель, member — сотрудник"),
  },
  async run(a, ctx) {
    await ctx.rpc("org_member_set", { p_unit: a.unit_id, p_user: a.user_id, p_role: a.role });
    const [unit, people] = await Promise.all([unitBrief(ctx, a.unit_id), ctx.people([a.user_id])]);
    return {
      saved: true,
      user: person(a.user_id, people),
      unit,
      role: MEMBER_ROLE_LABEL[a.role].toLowerCase(),
    };
  },
});

const memberRemove = defineTool({
  name: "manage_unit_member_remove",
  section: "manage",
  title: "Убрать из подразделения",
  description: `Убирает человека из подразделения. Он сразу теряет роли, которые получал через это подразделение;
    личные роли остаются. Вернуть — manage_unit_member_set.`,
  write: true,
  destructive: true,
  idempotent: true,
  rights: STRUCTURE_RIGHTS,
  input: {
    unit_id: zUnit,
    user_id: zId("id человека из состава подразделения (manage_units_tree)"),
  },
  async run(a, ctx) {
    await ctx.rpc("org_member_set", { p_unit: a.unit_id, p_user: a.user_id, p_role: null });
    const [unit, people] = await Promise.all([unitBrief(ctx, a.unit_id), ctx.people([a.user_id])]);
    return { removed: true, user: person(a.user_id, people), unit };
  },
});

// ================================================================ должности

const positionsList = defineTool({
  name: "manage_positions_list",
  section: "manage",
  title: "Должности",
  description: `Должности портала — вкладка «Должности» «Оргструктуры»: id, название, описание, сколько людей на
    должности и роли, выданные должности (их получает каждый с этой должностью, и будущие). Должность человеку ставит
    manage_user_update.`,
  rights: VIEW_RIGHTS,
  input: {},
  async run(_a, ctx) {
    const [positions, holders, assignments, roles, studios, brands, tz] = await Promise.all([
      loadPositions(ctx),
      // Только должности людей — без всего списка пользователей с ролями.
      rows<{ position_id: string }>(
        ctx.db.from("portal_users").select("position_id").not("position_id", "is", null),
      ),
      loadGroupAssignments(ctx),
      loadRoleNames(ctx),
      loadStudios(ctx),
      loadBrands(ctx),
      ctx.timeZone(),
    ]);
    const roleName = nameMap(roles, (r) => r.name);
    const scopeNames = {
      studio: nameMap(studios, (s) => s.name),
      brand: nameMap(brands, (b) => b.name),
    };
    const count = new Map<string, number>();
    for (const h of holders) count.set(h.position_id, (count.get(h.position_id) ?? 0) + 1);
    return {
      positions: positions.map((p) => ({
        id: p.id,
        name: p.name,
        description: p.description,
        people: count.get(p.id) ?? 0,
        roles: assignments
          .filter((x) => x.subject_type === "position" && x.position_id === p.id)
          .map((x) => ({
            assignment_id: x.id,
            role: { id: x.role_id, name: roleName.get(x.role_id) ?? "роль" },
            scope: scopeView(x, scopeNames),
            ...validityView(x, tz),
          })),
      })),
      url: ctx.link("/access/structure?tab=positions"),
    };
  },
});

const positionCreate = defineTool({
  name: "manage_position_create",
  section: "manage",
  title: "Создать должность",
  description: `Создаёт должность в справочнике. Название уникально. Возвращает id — его ставят человеку через
    manage_user_update, роль должности выдаёт manage_role_assign.`,
  write: true,
  rights: STRUCTURE_RIGHTS,
  input: {
    name: z.string().min(1).max(200).describe("Название должности"),
    description: z.string().max(1000).optional().describe("Пояснение"),
  },
  async run(a, ctx) {
    const id = await ctx.rpc<string>("org_position_save", {
      p: { id: null, name: a.name.trim(), description: a.description ?? "" },
    });
    return { created: true, position: { id, name: a.name.trim() } };
  },
});

const positionUpdate = defineTool({
  name: "manage_position_update",
  section: "manage",
  title: "Изменить должность",
  description: `Переименовывает должность или меняет её описание. Передавайте только то, что меняется.`,
  write: true,
  idempotent: true,
  rights: STRUCTURE_RIGHTS,
  input: {
    position_id: zPosition,
    name: z.string().min(1).max(200).optional().describe("Новое название"),
    description: z.string().max(1000).optional().describe("Новое описание; пустая строка — убрать"),
  },
  async run(a, ctx) {
    const before = (await loadPositions(ctx)).find((p) => p.id === a.position_id);
    if (!before) throw new ToolError("Должность не найдена — id смотрите в manage_positions_list");
    const p: Record<string, unknown> = { id: a.position_id };
    if (a.name !== undefined) p.name = a.name.trim();
    if (a.description !== undefined) p.description = a.description;
    if (Object.keys(p).length === 1) throw new ToolError("Не передано ни одного поля для правки");
    await ctx.rpc("org_position_save", { p });
    const after = (await loadPositions(ctx)).find((x) => x.id === a.position_id);
    return {
      updated: true,
      position: { id: a.position_id, name: after?.name, description: after?.description },
    };
  },
});

const positionDelete = defineTool({
  name: "manage_position_delete",
  section: "manage",
  title: "Удалить должность",
  description: `Удаляет должность навсегда: люди с ней остаются без должности, а роли, выданные должности, снимаются —
    люди теряют права, полученные через неё. Вместе с ней уходят назначения курсов «Академии» этой должности.`,
  write: true,
  destructive: true,
  rights: STRUCTURE_RIGHTS,
  input: { position_id: zPosition },
  async run(a, ctx) {
    const before = (await loadPositions(ctx)).find((p) => p.id === a.position_id);
    if (!before) throw new ToolError("Должность не найдена — id смотрите в manage_positions_list");
    await ctx.rpc("org_position_delete", { p_id: a.position_id });
    return { deleted: true, position: { id: before.id, name: before.name } };
  },
});

// ================================================================ сеть клубов

const clubView = (
  s: NetworkStudio,
  owners: { studio_id: string; user_id: string }[],
  people: Record<string, string>,
) => ({
  id: s.id,
  name: s.name,
  city: s.city,
  ownership: OWNERSHIP_LABEL[s.ownership] ?? s.ownership,
  owners: owners.filter((o) => o.studio_id === s.id).map((o) => person(o.user_id, people)),
});

const network = defineTool({
  name: "manage_network",
  section: "manage",
  title: "Сеть клубов",
  description: `Бренды и клубы сети — вкладка «Сеть клубов» «Оргструктуры»: у бренда — id, название, сокращение, цвет; у
    клуба — id, название, город, свой или франшиза, собственники (люди портала). id брендов и клубов нужны для области
    назначения роли (manage_role_assign) и фильтров. Можно отфильтровать по бренду, городу и названию.`,
  rights: VIEW_RIGHTS,
  input: {
    brand_id: zBrand.optional().describe("Только клубы этого бренда"),
    query: z.string().max(100).optional().describe("Поиск по названию клуба и городу"),
  },
  async run(a, ctx) {
    const [brands, studios, owners] = await Promise.all([
      loadBrands(ctx),
      loadStudios(ctx),
      loadOwners(ctx),
    ]);
    const q = (a.query ?? "").trim().toLowerCase();
    const clubs = studios.filter(
      (s) =>
        (!a.brand_id || s.brand_id === a.brand_id) &&
        (!q || `${s.name} ${s.city ?? ""}`.toLowerCase().includes(q)),
    );
    const shown = new Set(clubs.map((c) => c.id));
    const people = await ctx.people(
      owners.filter((o) => shown.has(o.studio_id)).map((o) => o.user_id),
    );
    return {
      clubs_total: clubs.length,
      brands: brands
        .filter((b) => !a.brand_id || b.id === a.brand_id)
        .map((b) => ({
          id: b.id,
          name: b.name,
          short_name: b.short_name,
          color: b.color,
          clubs: clubs.filter((s) => s.brand_id === b.id).map((s) => clubView(s, owners, people)),
        })),
      clubs_without_brand: clubs.filter((s) => !s.brand_id).map((s) => clubView(s, owners, people)),
      url: ctx.link("/access/structure?tab=network"),
    };
  },
});

const zColor = z.string().regex(HEX, "цвет — в формате #RRGGBB");

const brandCreate = defineTool({
  name: "manage_brand_create",
  section: "manage",
  title: "Создать бренд",
  description: `Создаёт бренд сети (например, Lady Stretch, Lady Jump). Название уникально. Клубы привязываются к
    бренду через manage_club_create и manage_club_update. Возвращает id бренда.`,
  write: true,
  rights: STRUCTURE_RIGHTS,
  input: {
    name: z.string().min(1).max(120).describe("Название бренда"),
    short_name: z.string().max(20).optional().describe("Сокращение, например LS"),
    color: zColor.optional().describe("Цвет бренда, #RRGGBB"),
  },
  async run(a, ctx) {
    const id = await ctx.rpc<string>("org_brand_save", {
      p: { id: null, name: a.name.trim(), short_name: a.short_name ?? "", color: a.color ?? "" },
    });
    return { created: true, brand: { id, name: a.name.trim() } };
  },
});

const brandUpdate = defineTool({
  name: "manage_brand_update",
  section: "manage",
  title: "Изменить бренд",
  description: `Меняет название, сокращение или цвет бренда. Передавайте только то, что меняется.`,
  write: true,
  idempotent: true,
  rights: STRUCTURE_RIGHTS,
  input: {
    brand_id: zBrand,
    name: z.string().min(1).max(120).optional().describe("Новое название"),
    short_name: z.string().max(20).optional().describe("Сокращение; пустая строка — убрать"),
    color: zColor.nullable().optional().describe("Цвет, #RRGGBB; null — без цвета"),
  },
  async run(a, ctx) {
    const before = (await loadBrands(ctx)).find((b) => b.id === a.brand_id);
    if (!before) throw new ToolError("Бренд не найден — id смотрите в manage_network");
    const p: Record<string, unknown> = { id: a.brand_id };
    if (a.name !== undefined) p.name = a.name.trim();
    if (a.short_name !== undefined) p.short_name = a.short_name;
    if (a.color !== undefined) p.color = a.color ?? "";
    if (Object.keys(p).length === 1) throw new ToolError("Не передано ни одного поля для правки");
    await ctx.rpc("org_brand_save", { p });
    const after = (await loadBrands(ctx)).find((b) => b.id === a.brand_id);
    return {
      updated: true,
      brand: {
        id: a.brand_id,
        name: after?.name,
        short_name: after?.short_name,
        color: after?.color,
      },
    };
  },
});

const brandDelete = defineTool({
  name: "manage_brand_delete",
  section: "manage",
  title: "Удалить бренд",
  description: `Удаляет бренд навсегда. Бренд с клубами удалить нельзя — сначала переведите клубы в другой бренд
    (manage_club_update). Из назначений ролей «в клубах бренда» этот бренд убирается.`,
  write: true,
  destructive: true,
  rights: STRUCTURE_RIGHTS,
  input: { brand_id: zBrand },
  async run(a, ctx) {
    const before = (await loadBrands(ctx)).find((b) => b.id === a.brand_id);
    if (!before) throw new ToolError("Бренд не найден — id смотрите в manage_network");
    await ctx.rpc("org_brand_delete", { p_id: a.brand_id });
    return { deleted: true, brand: { id: before.id, name: before.name } };
  },
});

async function clubBrief(ctx: ToolContext, id: string) {
  const [studios, brands, owners] = await Promise.all([
    loadStudios(ctx),
    loadBrands(ctx),
    loadOwners(ctx),
  ]);
  const s = studios.find((x) => x.id === id);
  if (!s) return { id };
  const people = await ctx.people(owners.filter((o) => o.studio_id === id).map((o) => o.user_id));
  const brand = brands.find((b) => b.id === s.brand_id);
  return {
    ...clubView(s, owners, people),
    brand: brand ? { id: brand.id, name: brand.name } : undefined,
  };
}

const zOwners = z
  .array(zId("id человека портала из manage_users_list"))
  .max(50)
  .describe(
    "Собственники клуба — люди портала; список заменяет прежний целиком, [] — без собственников",
  );

const clubCreate = defineTool({
  name: "manage_club_create",
  section: "manage",
  title: "Создать клуб",
  description: `Заводит клуб в сети — «Сеть клубов» → «Новый клуб»: название, бренд, свой или франшиза, город,
    собственники. Нужны права «Создаёт клубы» и «Оргструктура и сеть». Клуб заводится пакетным («Зал с пакетами
    тренировок»), часовой пояс — Москва; логотип, цвет и пояс настраиваются в портале. Роли с областью «все клубы» и
    «клубы бренда» начинают действовать в новом клубе сразу. Удалить клуб можно только в портале.`,
  write: true,
  rights: ["studios.create"],
  input: {
    name: z.string().min(1).max(120).describe("Название клуба"),
    brand_id: zBrand.optional(),
    ownership: z
      .enum(["own", "franchise"])
      .default("own")
      .describe("own — свой клуб, franchise — франшиза"),
    city: z.string().max(100).optional().describe("Город"),
    owner_ids: zOwners.optional(),
  },
  async run(a, ctx) {
    const id = await ctx.rpc<string>("org_studio_create", {
      p: {
        name: a.name.trim(),
        brand_id: a.brand_id ?? "",
        ownership: a.ownership,
        city: a.city ?? "",
        owner_ids: a.owner_ids ?? [],
        format: "packages",
      },
    });
    return { created: true, club: await clubBrief(ctx, id) };
  },
});

const clubUpdate = defineTool({
  name: "manage_club_update",
  section: "manage",
  title: "Изменить клуб",
  description: `Меняет клуб в «Сети клубов»: название, бренд, свой или франшиза, город и собственников. Передавайте
    только то, что меняется. Смена бренда и собственников пересчитывает права: роли «в клубах бренда» и «клубы
    собственника» начинают или перестают действовать в этом клубе. Если от этого у людей прибавятся права, которых
    сотрудник сам выдать не может, база откажет.`,
  write: true,
  destructive: true,
  idempotent: true,
  rights: STRUCTURE_RIGHTS,
  input: {
    club_id: zClub,
    name: z.string().min(1).max(120).optional().describe("Новое название"),
    brand_id: zBrand
      .nullable()
      .optional()
      .describe("Бренд — id из manage_network; null — без бренда"),
    ownership: z
      .enum(["own", "franchise"])
      .optional()
      .describe("own — свой клуб, franchise — франшиза"),
    city: z.string().max(100).optional().describe("Город; пустая строка — убрать"),
    owner_ids: zOwners.optional(),
  },
  async run(a, ctx) {
    const p: Record<string, unknown> = {};
    if (a.name !== undefined) p.name = a.name.trim();
    if (a.brand_id !== undefined) p.brand_id = a.brand_id ?? "";
    if (a.ownership !== undefined) p.ownership = a.ownership;
    if (a.city !== undefined) p.city = a.city;
    if (a.owner_ids !== undefined) p.owner_ids = a.owner_ids;
    if (Object.keys(p).length === 0) throw new ToolError("Не передано ни одного поля для правки");
    await ctx.rpc("org_studio_save", { p_studio: a.club_id, p });
    return { updated: true, club: await clubBrief(ctx, a.club_id) };
  },
});

const ownedClubsSet = defineTool({
  name: "manage_user_owned_clubs_set",
  section: "manage",
  title: "Клубы собственника",
  description: `Задаёт, собственником каких клубов записан человек, — блок «Собственник клубов» в карточке пользователя.
    Список заменяет прежний целиком; [] — человек больше не собственник. Роли с областью «клубы собственника»
    пересчитываются сразу: человек получает или теряет права в этих клубах. Свои клубы себе не меняют — это делает
    другой администратор.`,
  write: true,
  destructive: true,
  idempotent: true,
  rights: STRUCTURE_RIGHTS,
  input: {
    user_id: zId("id человека портала из manage_users_list"),
    club_ids: z
      .array(zClub)
      .max(200)
      .describe("Клубы, где человек собственник (id из manage_network); [] — ни одного"),
  },
  async run(a, ctx) {
    await ctx.rpc("org_user_studios_set", { p_user: a.user_id, p_studios: a.club_ids });
    const [studios, owners, people] = await Promise.all([
      loadStudios(ctx),
      loadOwners(ctx),
      ctx.people([a.user_id]),
    ]);
    const name = nameMap(studios, (s) => s.name);
    return {
      saved: true,
      user: person(a.user_id, people),
      owned_clubs: owners
        .filter((o) => o.user_id === a.user_id)
        .map((o) => ({ id: o.studio_id, name: name.get(o.studio_id) ?? "клуб" })),
    };
  },
});

export const MANAGE_STRUCTURE_TOOLS: ToolDef[] = [
  unitsTree,
  unitCreate,
  unitUpdate,
  unitDelete,
  memberSet,
  memberRemove,
  positionsList,
  positionCreate,
  positionUpdate,
  positionDelete,
  network,
  brandCreate,
  brandUpdate,
  brandDelete,
  clubCreate,
  clubUpdate,
  ownedClubsSet,
];
