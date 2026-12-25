import { z } from "zod/v4";

import { hasStudioPerms, roleSummary } from "@/lib/access/logic";
import type { AccessRole, Assignment, PermissionDef, RolePerm } from "@/lib/access/types";
import type { ReachKind, RoleReach } from "@/lib/people-reach";

import { defineTool, ToolError, zId, type ToolContext, type ToolDef } from "../tool";
import {
  blockLabel,
  isoOrNull,
  loadBrands,
  loadCatalog,
  loadKbBaseNames,
  loadPositions,
  loadRoleNames,
  loadStudios,
  loadUnits,
  nameMap,
  permissionsView,
  person,
  REACH_KINDS,
  REACH_TITLE,
  ROLES_RIGHTS,
  rows,
  SCOPE_HELP,
  scopeFromDb,
  scopeToDb,
  scopeView,
  subjectView,
  targetUserIds,
  targetView,
  toRolePerms,
  USERS_RIGHTS,
  validityView,
  VIEW_RIGHTS,
  zPermission,
  zReachTargets,
  zScope,
  zScopeIds,
  zValidFrom,
  zValidUntil,
} from "./manage-common.server";

/**
 * «Управление» → «Роли»: каталог прав, роли с матрицей прав и «Кому можно»,
 * назначения ролей (человеку, подразделению, должности × клубы × срок). Те же
 * RPC, что у страниц `/access/roles` и окна «Назначить роль»: база сама не
 * даст выдать больше своих прав (`access_grant_problem`) и снять последнего
 * суперадминистратора (`access_guard`).
 */

const zRole = zId("id роли из manage_roles_list");
const zAssignment = zId(
  "id назначения: assignment_id из manage_user_get, manage_role_get или manage_units_tree",
);

const zReachRule = z.object({
  mode: z
    .enum(["unset", "all", "list"])
    .describe(
      "unset — не задано (роль на это не влияет), all — все люди портала, list — только выбранные в targets",
    ),
  targets: zReachTargets
    .optional()
    .describe("Для mode = list: подразделения (с нижними), роли, люди. Пустой список — никого"),
});
const zReach = z
  .object({
    see: zReachRule.optional().describe(REACH_TITLE.see),
    message: zReachRule.optional().describe(REACH_TITLE.message),
    task: zReachRule.optional().describe(REACH_TITLE.task),
    meet: zReachRule.optional().describe(REACH_TITLE.meet),
  })
  .describe(
    "«Кому можно» роли — четыре независимые настройки. Роли человека складываются; не задано ни в одной — доступны все. Переданная настройка заменяется целиком, непереданные не меняются",
  );
type ReachInput = z.infer<typeof zReach>;

function reachToDb(input: ReachInput) {
  const out: Partial<Record<ReachKind, { mode: "all" | "list" | null; targets: unknown[] }>> = {};
  for (const kind of REACH_KINDS) {
    const rule = input[kind];
    if (!rule) continue;
    if (rule.mode !== "list" && rule.targets?.length) {
      throw new ToolError(`«${REACH_TITLE[kind]}»: targets указывают только при mode = list`);
    }
    out[kind] = {
      mode: rule.mode === "unset" ? null : rule.mode,
      targets: rule.mode === "list" ? (rule.targets ?? []) : [],
    };
  }
  return out;
}

const ROLE_NOT_FOUND = "Роль не найдена — id ролей смотрите в manage_roles_list";

type RoleBase = Pick<
  AccessRole,
  "id" | "name" | "description" | "color" | "locked" | "permissions"
>;

/** Роль с правами — прямым чтением под RLS: без счётчиков всех ролей (`access_roles_list`). */
async function loadRole(ctx: ToolContext, roleId: string): Promise<RoleBase> {
  const [found, permissions] = await Promise.all([
    rows<Omit<RoleBase, "permissions">>(
      ctx.db
        .from("access_roles")
        .select("id, name, description, color, locked")
        .eq("id", roleId)
        .is("personal_user_id", null),
    ),
    rows<RolePerm>(
      ctx.db
        .from("access_role_permissions")
        .select("perm_key, target_id, level")
        .eq("role_id", roleId),
    ),
  ]);
  if (!found[0]) throw new ToolError(ROLE_NOT_FOUND);
  return { ...found[0], permissions };
}

/** Роль со счётчиками и «можно ли выдать» — для карточки. */
async function loadRoleFull(ctx: ToolContext, roleId: string): Promise<AccessRole> {
  const roles = (await ctx.rpc<AccessRole[]>("access_roles_list")) ?? [];
  const role = roles.find((r) => r.id === roleId);
  if (!role) throw new ToolError(ROLE_NOT_FOUND);
  return role;
}

async function roleView(ctx: ToolContext, role: AccessRole) {
  const [reach, assignments, catalog, bases, units, positions, roles, studios, brands, tz] =
    await Promise.all([
      ctx.rpc<RoleReach>("access_role_reach_get", { p_role: role.id }),
      rows<Assignment>(
        ctx.db.from("access_assignments").select("*").eq("role_id", role.id).order("created_at"),
      ),
      loadCatalog(ctx),
      loadKbBaseNames(ctx),
      loadUnits(ctx),
      loadPositions(ctx),
      loadRoleNames(ctx),
      loadStudios(ctx),
      loadBrands(ctx),
      ctx.timeZone(),
    ]);
  const people = await ctx.people([
    ...assignments.map((x) => x.user_id),
    ...targetUserIds(REACH_KINDS.map((k) => reach?.[k]?.targets)),
  ]);
  const unit = nameMap(units, (u) => u.name);
  const names = {
    unit,
    position: nameMap(positions, (p) => p.name),
    role: nameMap(roles, (r) => r.name),
    people,
  };
  const scopeNames = {
    studio: nameMap(studios, (s) => s.name),
    brand: nameMap(brands, (b) => b.name),
  };
  return {
    id: role.id,
    name: role.name,
    description: role.description,
    color: role.color,
    locked: role.locked ? "права этой роли не меняются (суперадминистратор)" : undefined,
    starter_role: role.system_key ?? undefined,
    club_scoped: hasStudioPerms(role.permissions, catalog) || undefined,
    people_now: role.users,
    cannot_assign: role.grant_problem,
    permissions: permissionsView(
      role.permissions,
      catalog,
      nameMap(bases, (b) => b.title),
    ),
    reach: REACH_KINDS.map((k) => ({
      kind: k,
      title: REACH_TITLE[k],
      mode: reach?.[k]?.mode ?? "unset",
      targets: (reach?.[k]?.targets ?? []).map((t) => targetView(t, names)),
    })),
    // «Кому выдана».
    assignments: assignments.map((x) => ({
      assignment_id: x.id,
      to: subjectView(x, names),
      scope: scopeView(x, scopeNames),
      ...validityView(x, tz),
      note: x.note,
    })),
    url: ctx.link(`/access/roles/${role.id}`),
  };
}

// ================================================================ чтение

const catalog = defineTool({
  name: "manage_permissions_catalog",
  section: "manage",
  title: "Каталог прав",
  description: `Все права, из которых собираются роли, — матрица в карточке роли: блок, ключ, название, пояснение,
    где действует (scope: studio — в клубах назначения роли, network — во всей сети) и уровни (levels), если право не
    просто «включено». Ключи нужны для manage_role_create, manage_role_update и manage_user_personal_rights_set. Право
    kb.base выдаётся на конкретную базу знаний (kb_base_id) или на все; разделы клуба (club.*) работают только вместе
    с studio.tier.`,
  rights: VIEW_RIGHTS,
  input: {},
  async run(_a, ctx) {
    const list = await loadCatalog(ctx);
    const blocks = new Map<string, unknown[]>();
    for (const p of list) {
      const block = blockLabel(p.block);
      blocks.set(block, [
        ...(blocks.get(block) ?? []),
        {
          key: p.key,
          label: p.label,
          hint: p.hint,
          scope: p.scope,
          levels: p.levels.length === 1 && p.levels[0] === "on" ? undefined : p.levels,
          per_kb_base: p.target === "kb_base" || undefined,
        },
      ]);
    }
    return { blocks: [...blocks.entries()].map(([block, rights]) => ({ block, rights })) };
  },
});

const list = defineTool({
  name: "manage_roles_list",
  section: "manage",
  title: "Роли",
  description: `Роли портала — страница «Управление» → «Роли»: id, название, описание, краткая сводка прав, сколько
    назначений и скольким людям роль действует сейчас, cannot_assign — почему сотрудник не может её выдать (нет — может).
    Права роли целиком, «Кому можно» и кому выдана — manage_role_get.`,
  rights: VIEW_RIGHTS,
  input: {
    query: z.string().max(100).optional().describe("Поиск по названию и описанию"),
  },
  async run(a, ctx) {
    const [roles, perms] = await Promise.all([
      ctx.rpc<AccessRole[]>("access_roles_list"),
      loadCatalog(ctx),
    ]);
    const q = (a.query ?? "").trim().toLowerCase();
    return {
      roles: (roles ?? [])
        .filter((r) => !q || `${r.name} ${r.description ?? ""}`.toLowerCase().includes(q))
        .map((r) => ({
          id: r.id,
          name: r.name,
          description: r.description,
          summary: roleSummary(r.permissions, perms),
          locked: r.locked || undefined,
          assignments: r.assignments,
          people_now: r.users,
          cannot_assign: r.grant_problem,
          url: ctx.link(`/access/roles/${r.id}`),
        })),
    };
  },
});

const get = defineTool({
  name: "manage_role_get",
  section: "manage",
  title: "Роль целиком",
  description: `Карточка роли: права по блокам (ключ, название, уровень, база знаний), «Кому можно» — кого люди с этой
    ролью видят, кому пишут, ставят задачи, кого зовут на встречи (mode: unset — не задано, all — все, list — выбранные),
    и «Кому выдана» — назначения человеку, подразделению или должности с областью и сроком (assignment_id — для
    manage_assignment_update и manage_assignment_remove).`,
  rights: VIEW_RIGHTS,
  input: { role_id: zRole },
  async run(a, ctx) {
    return roleView(ctx, await loadRoleFull(ctx, a.role_id));
  },
});

// ================================================================ роли

const HEX = /^#[0-9a-fA-F]{6}$/;
const zColor = z
  .string()
  .regex(HEX, "цвет — в формате #RRGGBB")
  .describe("Цвет плашки роли, #RRGGBB");

const create = defineTool({
  name: "manage_role_create",
  section: "manage",
  title: "Создать роль",
  description: `Создаёт роль — набор прав из каталога (manage_permissions_catalog). Роль сама никому не выдана: её
    назначают через manage_role_assign. Разделы клуба (club.*) требуют право studio.tier. Роль с правом portal.admin
    создаёт только суперадминистратор; остальные добавляют в роль только права, которые есть у них самих. Название
    уникально. Можно сразу задать «Кому можно» (reach). Возвращает карточку
    созданной роли.`,
  write: true,
  rights: ROLES_RIGHTS,
  input: {
    name: z.string().min(1).max(120).describe("Название роли"),
    description: z.string().max(1000).optional().describe("Для кого роль и что она даёт"),
    color: zColor.optional(),
    permissions: z.array(zPermission).max(200).default([]).describe("Права роли"),
    reach: zReach.optional(),
  },
  async run(a, ctx) {
    const perms = toRolePerms(a.permissions, await loadCatalog(ctx));
    const id = await ctx.rpc<string>("access_role_save", {
      p: {
        id: null,
        name: a.name.trim(),
        description: a.description ?? "",
        color: a.color ?? "",
        permissions: perms,
        ...(a.reach ? { reach: reachToDb(a.reach) } : {}),
      },
    });
    return roleView(ctx, await loadRoleFull(ctx, id));
  },
});

const samePerm = (a: RolePerm, b: RolePerm) =>
  a.perm_key === b.perm_key && (a.target_id ?? null) === (b.target_id ?? null);

const update = defineTool({
  name: "manage_role_update",
  section: "manage",
  title: "Изменить роль",
  description: `Меняет роль: название, описание, цвет, права и «Кому можно». Права меняются точечно: grant — добавить
    право или сменить его уровень, revoke — убрать; остальные права роли остаются. Права всех людей с этой ролью
    пересчитываются сразу — правка действует на каждого, кому роль выдана (сколько их — people_now в manage_role_get).
    Роль суперадминистратора не меняется; право portal.admin добавляет и убирает только суперадминистратор; портал не
    может остаться без суперадминистратора. Добавить можно только права, которые есть у самого сотрудника; права и
    «Кому можно» роли, выданной ему самому, меняет другой администратор. Возвращает карточку роли после правки.`,
  write: true,
  destructive: true,
  idempotent: true,
  rights: ROLES_RIGHTS,
  input: {
    role_id: zRole,
    name: z.string().min(1).max(120).optional().describe("Новое название"),
    description: z.string().max(1000).optional().describe("Новое описание; пустая строка — убрать"),
    color: zColor.nullable().optional().describe("Цвет плашки, #RRGGBB; null — без цвета"),
    grant: z
      .array(zPermission)
      .max(200)
      .optional()
      .describe("Права, которые добавить (или сменить уровень)"),
    revoke: z
      .array(zPermission.omit({ level: true }))
      .max(200)
      .optional()
      .describe("Права, которые убрать: key и, для kb.base, kb_base_id"),
    reach: zReach.optional(),
  },
  async run(a, ctx) {
    const [role, perms] = await Promise.all([loadRole(ctx, a.role_id), loadCatalog(ctx)]);
    let next: RolePerm[] = role.permissions;
    if (a.revoke?.length) {
      const drop = a.revoke.map((p) => ({
        perm_key: p.key,
        target_id: p.kb_base_id ?? null,
        level: "on",
      }));
      const missing = drop.filter((d) => !next.some((p) => samePerm(p, d)));
      if (missing.length) {
        throw new ToolError(
          `У роли нет прав: ${missing.map((m) => m.perm_key).join(", ")} — её права смотрите в manage_role_get`,
        );
      }
      next = next.filter((p) => !drop.some((d) => samePerm(p, d)));
    }
    if (a.grant?.length) {
      const add = toRolePerms(a.grant, perms);
      next = [...next.filter((p) => !add.some((x) => samePerm(p, x))), ...add];
    }
    await ctx.rpc("access_role_save", {
      p: {
        id: role.id,
        name: (a.name ?? role.name).trim(),
        description: a.description ?? role.description ?? "",
        color: a.color === undefined ? (role.color ?? "") : (a.color ?? ""),
        permissions: next,
        ...(a.reach ? { reach: reachToDb(a.reach) } : {}),
      },
    });
    // У роли суперадминистратора база права и «Кому можно» не меняет — молча.
    const warning =
      role.locked && (a.grant?.length || a.revoke?.length || a.reach)
        ? "Права и «Кому можно» этой роли не меняются (роль суперадминистратора) — изменены только название, описание и цвет"
        : undefined;
    return { warning, ...(await roleView(ctx, await loadRoleFull(ctx, role.id))) };
  },
});

const remove = defineTool({
  name: "manage_role_delete",
  section: "manage",
  title: "Удалить роль",
  description: `Удаляет роль навсегда. Удалить можно только роль, которая никому не выдана (сначала снимите её
    назначения — manage_assignment_remove) и не назначает курсы «Академии». Роль суперадминистратора не удаляется.`,
  write: true,
  destructive: true,
  rights: ROLES_RIGHTS,
  input: { role_id: zRole },
  async run(a, ctx) {
    const role = await loadRole(ctx, a.role_id);
    await ctx.rpc("access_role_delete", { p_id: role.id });
    return { deleted: true, role: { id: role.id, name: role.name } };
  },
});

// ================================================================ назначения

type ScopeArgs = { scope: "all" | "brands" | "clubs" | "owned"; scope_ids?: string[] };

function checkScope(a: ScopeArgs) {
  const needIds = a.scope === "brands" || a.scope === "clubs";
  if (needIds && !a.scope_ids?.length) {
    throw new ToolError(
      a.scope === "brands"
        ? "Для scope = brands укажите scope_ids — id брендов из manage_network"
        : "Для scope = clubs укажите scope_ids — id клубов из manage_network",
    );
  }
  if (!needIds && a.scope_ids?.length) {
    throw new ToolError("scope_ids указывают только для scope = brands или clubs");
  }
}

function checkTerm(from: string | null, until: string | null) {
  if (from && until && Date.parse(until) <= Date.parse(from)) {
    throw new ToolError("Окончание (valid_until) должно быть позже начала (valid_from)");
  }
}

async function assignmentView(ctx: ToolContext, id: string) {
  const [found, units, positions, roles, studios, brands, tz] = await Promise.all([
    rows<Assignment>(ctx.db.from("access_assignments").select("*").eq("id", id)),
    loadUnits(ctx),
    loadPositions(ctx),
    loadRoleNames(ctx),
    loadStudios(ctx),
    loadBrands(ctx),
    ctx.timeZone(),
  ]);
  const x = found[0];
  if (!x) return { assignment_id: id };
  const people = await ctx.people([x.user_id]);
  return {
    assignment_id: x.id,
    role: { id: x.role_id, name: nameMap(roles, (r) => r.name).get(x.role_id) ?? "роль" },
    to: subjectView(x, {
      unit: nameMap(units, (u) => u.name),
      position: nameMap(positions, (p) => p.name),
      people,
    }),
    scope: scopeView(x, {
      studio: nameMap(studios, (s) => s.name),
      brand: nameMap(brands, (b) => b.name),
    }),
    ...validityView(x, tz),
    note: x.note,
  };
}

async function loadAssignment(ctx: ToolContext, id: string): Promise<Assignment> {
  const found = await rows<Assignment>(ctx.db.from("access_assignments").select("*").eq("id", id));
  if (!found[0]) {
    throw new ToolError(
      "Назначение не найдено — id назначений смотрите в manage_user_get или manage_role_get",
    );
  }
  return found[0];
}

/**
 * Роль без прав «в клубе»: клубы не важны — область «вся сеть», как в окне
 * «Назначить роль». Если просили другую область — `warning` словами.
 */
function finalScope(
  role: RoleBase,
  perms: PermissionDef[],
  scope: ScopeArgs,
  asked = true,
): { db: { scope_type: string; scope_ids: string[] }; warning?: string } {
  if (!hasStudioPerms(role.permissions, perms)) {
    return {
      db: { scope_type: "all", scope_ids: [] },
      warning:
        asked && scope.scope !== "all"
          ? `У роли «${role.name}» нет прав «в клубе», поэтому область — «вся сеть»: выбранные клубы и бренды на неё не влияют`
          : undefined,
    };
  }
  return { db: { scope_type: scopeToDb(scope.scope), scope_ids: scope.scope_ids ?? [] } };
}

const assign = defineTool({
  name: "manage_role_assign",
  section: "manage",
  title: "Назначить роль",
  description: `Выдаёт роль — окно «Назначить роль»: человеку (user_id), подразделению (unit_id — всем или только
    руководителям и заместителям, с подразделениями ниже или без; роль получат и будущие сотрудники) или должности
    (position_id). Укажите ровно одного получателя; нескольким людям сразу — user_ids (у каждого своё назначение, в
    ответе — кому выдано и кому отказано с причиной). ${SCOPE_HELP} Срок — valid_from / valid_until (временный и
    демо-доступ). Права начинают действовать сразу. База не даст выдать больше своих прав: только с правом «Управляет
    пользователями», в своих клубах и не шире своих прав; подразделению и должности роль выдаёт администратор всех
    пользователей; себе — только суперадминистратор. Возвращает назначение (assignment_id).`,
  write: true,
  destructive: true,
  rights: USERS_RIGHTS,
  input: {
    role_id: zRole,
    user_id: zId("Человеку: id из manage_users_list или people_find").optional(),
    user_ids: z
      .array(zId("id человека"))
      .min(1)
      .max(100)
      .optional()
      .describe("Нескольким людям сразу (до 100) — вместо user_id"),
    unit_id: zId("Подразделению: id из manage_units_tree").optional(),
    position_id: zId("Должности: id из manage_positions_list").optional(),
    unit_who: z
      .enum(["all", "heads"])
      .default("all")
      .describe("Для подразделения: all — всем, heads — только руководителям и заместителям"),
    with_subunits: z
      .boolean()
      .default(false)
      .describe("Для подразделения: и в подразделениях ниже по дереву"),
    scope: zScope.default("all"),
    scope_ids: zScopeIds.optional(),
    valid_from: zValidFrom.optional(),
    valid_until: zValidUntil.optional(),
    note: z.string().max(500).optional().describe("Заметка к назначению"),
  },
  async run(a, ctx) {
    const subjects = [a.user_id, a.user_ids, a.unit_id, a.position_id].filter(Boolean);
    if (subjects.length !== 1) {
      throw new ToolError(
        "Укажите ровно одного получателя: user_id, user_ids, unit_id или position_id",
      );
    }
    checkScope(a);
    const from = isoOrNull(a.valid_from);
    const until = isoOrNull(a.valid_until);
    checkTerm(from, until);
    const [role, perms] = await Promise.all([loadRole(ctx, a.role_id), loadCatalog(ctx)]);
    const scope = finalScope(role, perms, a);
    const save = (userId: string | null) =>
      ctx.rpc<string>("access_assignment_save", {
        p: {
          id: null,
          role_id: role.id,
          subject_type: userId ? "user" : a.unit_id ? "unit" : "position",
          user_id: userId,
          unit_id: a.unit_id ?? null,
          position_id: a.position_id ?? null,
          unit_members: a.unit_who,
          with_subunits: a.with_subunits,
          ...scope.db,
          valid_from: from,
          valid_until: until,
          note: a.note ?? "",
        },
      });
    if (!a.user_ids) {
      const id = await save(a.user_id ?? null);
      return { warning: scope.warning, assigned: true, ...(await assignmentView(ctx, id)) };
    }
    // Нескольким: по очереди, отказ одному не мешает остальным.
    const ids = [...new Set(a.user_ids)];
    const done: { user_id: string; assignment_id: string }[] = [];
    const refused: { user_id: string; reason: string }[] = [];
    for (const userId of ids) {
      try {
        done.push({ user_id: userId, assignment_id: await save(userId) });
      } catch (e) {
        if (!(e instanceof ToolError)) throw e;
        refused.push({ user_id: userId, reason: e.message });
      }
    }
    const people = await ctx.people(ids);
    const sample = done[0] ? await assignmentView(ctx, done[0].assignment_id) : null;
    return {
      warning: scope.warning,
      assigned: done.length,
      refused_count: refused.length,
      role: { id: role.id, name: role.name },
      scope: sample && "scope" in sample ? sample.scope : undefined,
      valid_from: sample && "valid_from" in sample ? sample.valid_from : undefined,
      valid_until: sample && "valid_until" in sample ? sample.valid_until : undefined,
      refused: refused.map((r) => ({ ...person(r.user_id, people), reason: r.reason })),
      assigned_to: done.map((d) => ({
        ...person(d.user_id, people),
        assignment_id: d.assignment_id,
      })),
    };
  },
});

const assignmentUpdate = defineTool({
  name: "manage_assignment_update",
  section: "manage",
  title: "Изменить назначение роли",
  description: `Меняет действующее назначение роли: область (клубы), срок, заметку, у подразделения — кому (всем или
    руководителям) и «в подразделениях ниже». Получатель и роль не меняются — для этого снимите назначение и выдайте
    новое. Передавайте только то, что меняется; valid_from / valid_until = null — убрать срок. Права пересчитываются
    сразу. Те же ограничения, что у manage_role_assign.`,
  write: true,
  destructive: true,
  idempotent: true,
  rights: USERS_RIGHTS,
  input: {
    assignment_id: zAssignment,
    scope: zScope.optional(),
    scope_ids: zScopeIds.optional(),
    unit_who: z
      .enum(["all", "heads"])
      .optional()
      .describe("Для подразделения: all — всем, heads — только руководителям и заместителям"),
    with_subunits: z.boolean().optional().describe("Для подразделения: и в подразделениях ниже"),
    valid_from: zValidFrom
      .nullable()
      .optional()
      .describe(
        "С какого момента действует — ISO 8601 со смещением, например 2026-12-25T10:00:00+03:00; null — сразу",
      ),
    valid_until: zValidUntil
      .nullable()
      .optional()
      .describe(
        "До какого момента действует — ISO 8601 со смещением, например 2026-12-31T23:59:00+03:00; null — бессрочно",
      ),
    note: z.string().max(500).optional().describe("Заметка; пустая строка — убрать"),
  },
  async run(a, ctx) {
    const old = await loadAssignment(ctx, a.assignment_id);
    if (a.scope_ids && !a.scope) {
      throw new ToolError("Вместе со scope_ids укажите scope: brands или clubs");
    }
    const scope: ScopeArgs = a.scope
      ? { scope: a.scope, scope_ids: a.scope_ids }
      : { scope: scopeFromDb(old.scope_type), scope_ids: old.scope_ids };
    checkScope(scope);
    const from = a.valid_from === undefined ? old.valid_from : isoOrNull(a.valid_from);
    const until = a.valid_until === undefined ? old.valid_until : isoOrNull(a.valid_until);
    checkTerm(from, until);
    const [role, perms] = await Promise.all([loadRole(ctx, old.role_id), loadCatalog(ctx)]);
    const final = finalScope(role, perms, scope, !!a.scope);
    await ctx.rpc("access_assignment_save", {
      p: {
        id: old.id,
        role_id: old.role_id,
        subject_type: old.subject_type,
        user_id: old.user_id,
        unit_id: old.unit_id,
        position_id: old.position_id,
        unit_members: a.unit_who ?? old.unit_members,
        with_subunits: a.with_subunits ?? old.with_subunits,
        ...final.db,
        valid_from: from,
        valid_until: until,
        note: a.note ?? old.note ?? "",
      },
    });
    return { warning: final.warning, updated: true, ...(await assignmentView(ctx, old.id)) };
  },
});

const assignmentRemove = defineTool({
  name: "manage_assignment_remove",
  section: "manage",
  title: "Снять назначение роли",
  description: `Снимает назначение роли — «Снять» в карточке человека, роли или подразделения. Права пересчитываются
    сразу: человек теряет то, что давала роль (снятие назначения подразделения или должности — у всех, кто получал роль
    через них). Назначение, по которому остался последний суперадминистратор, не снимается. Вернуть — выдать роль
    заново (manage_role_assign).`,
  write: true,
  destructive: true,
  rights: USERS_RIGHTS,
  input: { assignment_id: zAssignment },
  async run(a, ctx) {
    const old = await loadAssignment(ctx, a.assignment_id);
    const view = await assignmentView(ctx, old.id);
    await ctx.rpc("access_assignment_delete", { p_id: old.id });
    return { removed: true, ...view };
  },
});

export const MANAGE_ROLE_TOOLS: ToolDef[] = [
  catalog,
  list,
  get,
  create,
  update,
  remove,
  assign,
  assignmentUpdate,
  assignmentRemove,
];
