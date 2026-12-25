import { z } from "zod/v4";

import { LEVEL_LABEL, scopeText } from "@/lib/access/logic";
import type {
  Assignment,
  NetworkStudio,
  OrgBrand,
  OrgMember,
  OrgPosition,
  OrgUnit,
  PermissionDef,
  RolePerm,
  ScopeType,
  StudioOwner,
} from "@/lib/access/types";
import { isHiddenPermission } from "@/lib/launch";
import type { ReachKind, ReachTarget } from "@/lib/people-reach";

import { dbErrorText, type DbError } from "../errors";
import { zonedIso } from "../time";
import { prune, ToolError, zId, zMoment, type ToolContext } from "../tool";

/**
 * Общее для инструментов «Управления» (`manage_*`): права страниц, чтение
 * справочников так же, как их читает портал (`lib/access/data.ts` — таблицы
 * под RLS), подписи прав, областей и «Кому можно».
 */

/** Кто открывает «Пользователей», «Роли» и «Оргструктуру» на просмотр (canOpenManagePath). */
export const VIEW_RIGHTS = [
  "users.manage",
  "roles.manage",
  "audit.view",
  "structure.manage",
] as const;
export const USERS_RIGHTS = ["users.manage"] as const;
export const ROLES_RIGHTS = ["roles.manage"] as const;
export const STRUCTURE_RIGHTS = ["structure.manage"] as const;

type Query = PromiseLike<{ data: unknown; error: DbError | null }>;

/** Строки запроса к таблице; отказ базы — понятным текстом агенту. */
export async function rows<T>(query: Query): Promise<T[]> {
  const { data, error } = await query;
  if (error) throw new ToolError(dbErrorText(error));
  return (data ?? []) as T[];
}

// ---------------------------------------------------------------- размер ответа

/** Сколько знаков строк отдаём за раз: с запасом до общего предела ответа (60 000). */
export const PAGE_CHARS = 50_000;

/** Размер значения в ответе инструмента (пустые поля не считаются — их уберёт `prune`). */
export const answerSize = (value: unknown) => JSON.stringify(prune(value) ?? null).length;

/**
 * Первые строки страницы, которые помещаются в `budget` знаков; хотя бы одна.
 * Остальные — следующей страницей (has_more / next_offset считают от длины ответа).
 */
export function fitRows<T>(items: T[], budget = PAGE_CHARS): T[] {
  const out: T[] = [];
  let used = 0;
  for (const item of items) {
    const size = answerSize(item) + 1;
    if (out.length && used + size > budget) break;
    used += size;
    out.push(item);
  }
  return out;
}

/** Признак продолжения списка — ставится в ответе ПЕРЕД строками. */
export function pageInfo(total: number, offset: number, shown: number) {
  const next = offset + shown;
  return {
    total,
    has_more: next < total || undefined,
    next_offset: next < total ? next : undefined,
  };
}

// ---------------------------------------------------------------- свои данные

/** Поля, которые `access_user_save` не меняет у самого себя (кроме суперадминистратора). */
export const SELF_LOCKED: Record<string, string> = {
  user_type: "тип",
  position_id: "должность",
  access_until: "«Доступ до»",
};
export const selfLockedFields = (p: Record<string, unknown>) =>
  Object.keys(SELF_LOCKED).filter((key) => key in p);

// ---------------------------------------------------------------- справочники

export const loadUnits = (ctx: ToolContext) =>
  rows<OrgUnit>(
    ctx.db
      .from("org_units")
      .select("id, parent_id, name, description, sort_order, path")
      .order("sort_order")
      .order("name"),
  );

export const loadMembers = (ctx: ToolContext) =>
  rows<OrgMember>(ctx.db.from("org_unit_members").select("unit_id, user_id, member_role"));

export const loadPositions = (ctx: ToolContext) =>
  rows<OrgPosition>(
    ctx.db
      .from("org_positions")
      .select("id, name, description, sort_order")
      .order("sort_order")
      .order("name"),
  );

export const loadBrands = (ctx: ToolContext) =>
  rows<OrgBrand>(
    ctx.db
      .from("org_brands")
      .select("id, name, short_name, color, sort_order")
      .order("sort_order")
      .order("name"),
  );

export const loadStudios = (ctx: ToolContext) =>
  rows<NetworkStudio>(
    ctx.db.from("studios").select("id, name, format, brand_id, ownership, city").order("name"),
  );

export const loadOwners = (ctx: ToolContext) =>
  rows<StudioOwner>(ctx.db.from("studio_owners").select("studio_id, user_id"));

/** Каталог прав без прав разделов, которых нет на портале (как матрица роли). */
export async function loadCatalog(ctx: ToolContext): Promise<PermissionDef[]> {
  const all = await rows<PermissionDef>(
    ctx.db
      .from("access_permissions")
      .select("key, block, label, hint, scope, levels, target, sort_order")
      .order("sort_order"),
  );
  return all.filter((p) => !isHiddenPermission(p.key));
}

export type RoleName = { id: string; name: string };
/** Названия ролей (без личных прав) — для подписей. */
export const loadRoleNames = (ctx: ToolContext) =>
  rows<RoleName>(
    ctx.db.from("access_roles").select("id, name").is("personal_user_id", null).order("sort_order"),
  );

export type KbBaseName = { id: string; title: string };
export const loadKbBaseNames = (ctx: ToolContext) =>
  rows<KbBaseName>(
    ctx.db.from("kb_bases").select("id, title").order("sort_order").order("created_at"),
  );

export const nameMap = <T extends { id: string }>(list: T[], pick: (row: T) => string) =>
  new Map(list.map((row) => [row.id, pick(row)]));

export const named = (id: string | null | undefined, names: Map<string, string>, lost = "—") =>
  id ? { id, name: names.get(id) ?? lost } : undefined;

export const person = (id: string | null | undefined, names: Record<string, string>) =>
  id ? { id, name: names[id] ?? "Сотрудник" } : undefined;

// ---------------------------------------------------------------- права роли

const BLOCK_LABEL: Record<string, string> = {
  club: "Клуб — данные и разделы",
  sections: "Разделы админки",
  knowledge: "База знаний и Академия",
  analytics: "Аналитика",
  preview: "Тестовые разделы",
  admin: "Управление порталом",
};
export const blockLabel = (block: string) => BLOCK_LABEL[block] ?? block;

export const levelLabel = (level: string) => LEVEL_LABEL[level] ?? level;

/** Право роли на входе инструмента. */
export const zPermission = z.object({
  key: z
    .string()
    .min(1)
    .max(80)
    .describe("Ключ права из manage_permissions_catalog, например users.manage или kb.base"),
  level: z
    .string()
    .max(20)
    .optional()
    .describe(
      "Уровень — только у прав с уровнями (levels в каталоге): studio.tier — trainer / admin / owner, kb.base — view / edit. У остальных не указывать",
    ),
  kb_base_id: zId(
    "Только для kb.base: id базы знаний (manage_kb_bases); без него — все базы, и новые",
  ).optional(),
});
export type PermissionInput = z.infer<typeof zPermission>;

/** Право в виде базы (access_role_permissions); неверный ключ или уровень — понятный отказ. */
export function toRolePerms(input: PermissionInput[], catalog: PermissionDef[]): RolePerm[] {
  const byKey = new Map(catalog.map((p) => [p.key, p]));
  return input.map((p) => {
    const def = byKey.get(p.key);
    if (!def) {
      throw new ToolError(
        `Права «${p.key}» нет в каталоге — ключи смотрите в manage_permissions_catalog`,
      );
    }
    const simple = def.levels.length === 1 && def.levels[0] === "on";
    if (simple && p.level && p.level !== "on") {
      throw new ToolError(`У права «${def.label}» (${def.key}) уровней нет — level не указывайте`);
    }
    if (!simple && (!p.level || !def.levels.includes(p.level))) {
      throw new ToolError(
        `У права «${def.label}» (${def.key}) нужен level: ${def.levels.join(" / ")}`,
      );
    }
    if (p.kb_base_id && def.target !== "kb_base") {
      throw new ToolError(`kb_base_id указывается только у права kb.base, не у ${def.key}`);
    }
    return { perm_key: def.key, target_id: p.kb_base_id ?? null, level: p.level ?? "on" };
  });
}

/** Права роли с подписями, блоками — как матрица в карточке роли. */
export function permissionsView(
  perms: RolePerm[],
  catalog: PermissionDef[],
  kbBases: Map<string, string>,
) {
  const byKey = new Map(catalog.map((p) => [p.key, p]));
  const out = new Map<string, unknown[]>();
  const sorted = perms
    .filter((p) => byKey.has(p.perm_key))
    .sort((a, b) => byKey.get(a.perm_key)!.sort_order - byKey.get(b.perm_key)!.sort_order);
  for (const p of sorted) {
    const def = byKey.get(p.perm_key)!;
    const block = blockLabel(def.block);
    const item = {
      key: p.perm_key,
      label: def.label,
      level: p.level === "on" ? undefined : p.level,
      level_label: p.level === "on" ? undefined : levelLabel(p.level),
      kb_base:
        def.target === "kb_base"
          ? p.target_id
            ? { id: p.target_id, title: kbBases.get(p.target_id) ?? "база удалена или закрыта" }
            : "все базы знаний, и новые"
          : undefined,
      where: def.scope === "studio" ? "в клубах назначения" : undefined,
    };
    out.set(block, [...(out.get(block) ?? []), item]);
  }
  return [...out.entries()].map(([block, rights]) => ({ block, rights }));
}

// ---------------------------------------------------------------- назначения

export const SCOPE_INPUT = ["all", "brands", "clubs", "owned"] as const;
export type ScopeInput = (typeof SCOPE_INPUT)[number];
export const SCOPE_HELP =
  "Где действует роль: all — вся сеть (все клубы и новые), brands — клубы выбранных брендов (и новые), clubs — выбранные клубы, owned — «клубы собственника» (у каждого человека свои — где он записан собственником). Клубы важны только ролям с правами «в клубе» (доступ к данным клуба, разделы клуба, «Управляет пользователями»); у остальных ролей область всегда «вся сеть».";

export const zScope = z.enum(SCOPE_INPUT).describe(SCOPE_HELP);
export const zScopeIds = z
  .array(zId("id бренда или клуба из manage_network"))
  .max(500)
  .describe("Для scope = brands — id брендов, для clubs — id клубов (manage_network)");

export const scopeToDb = (scope: ScopeInput): ScopeType => (scope === "clubs" ? "studios" : scope);
export const scopeFromDb = (scope: ScopeType): ScopeInput =>
  scope === "studios" ? "clubs" : scope;

export type ScopeNames = { studio: Map<string, string>; brand: Map<string, string> };

/** Где действует назначение: код для следующих вызовов, подпись и клубы / бренды с id. */
export function scopeView(a: Pick<Assignment, "scope_type" | "scope_ids">, names: ScopeNames) {
  const from = a.scope_type === "brands" ? names.brand : names.studio;
  return {
    type: scopeFromDb(a.scope_type),
    label: scopeText(a, names),
    items:
      a.scope_type === "brands" || a.scope_type === "studios"
        ? a.scope_ids.map((id) => ({ id, name: from.get(id) ?? "удалён" }))
        : undefined,
  };
}

export type SubjectNames = {
  unit: Map<string, string>;
  position: Map<string, string>;
  people: Record<string, string>;
};

/** Кому выдано назначение. */
export function subjectView(a: Assignment, names: SubjectNames) {
  if (a.subject_type === "user") {
    return { type: "user", ...person(a.user_id, names.people) };
  }
  if (a.subject_type === "position") {
    return { type: "position", ...named(a.position_id, names.position, "должность удалена") };
  }
  return {
    type: "unit",
    ...named(a.unit_id, names.unit, "подразделение удалено"),
    who: a.unit_members === "heads" ? "руководители и заместители" : "все в подразделении",
    with_subunits: a.with_subunits || undefined,
  };
}

export function validityView(
  a: Pick<Assignment, "valid_from" | "valid_until">,
  tz: string,
  now = Date.now(),
) {
  const until = a.valid_until ? Date.parse(a.valid_until) : null;
  const from = a.valid_from ? Date.parse(a.valid_from) : null;
  return {
    valid_from: zonedIso(a.valid_from, tz),
    valid_until: zonedIso(a.valid_until, tz),
    expired: until !== null && until <= now ? true : undefined,
    not_started: from !== null && from > now ? true : undefined,
  };
}

export const zValidFrom = zMoment("С какого момента действует (без параметра — сразу)");
export const zValidUntil = zMoment(
  "До какого момента действует — временный или демо-доступ (без параметра — бессрочно)",
);

/** Момент для базы; пусто — null. */
export const isoOrNull = (value: string | null | undefined) =>
  value ? new Date(value).toISOString() : null;

// ---------------------------------------------------------------- «Кому можно»

export const REACH_KINDS: ReachKind[] = ["see", "message", "task", "meet"];
export const REACH_TITLE: Record<ReachKind, string> = {
  see: "Кого видит",
  message: "Кому пишет, звонит и кого добавляет в чаты",
  task: "Кому ставит задачи",
  meet: "Кого зовёт на встречи",
};

export const zReachTarget = z.object({
  type: z
    .enum(["unit", "role", "user"])
    .describe("unit — подразделение, role — роль, user — человек"),
  id: zId(
    "id подразделения (manage_units_tree, вместе с нижними), роли (manage_roles_list) или человека (manage_users_list)",
  ),
});
export const zReachTargets = z.array(zReachTarget).max(1000);

export type TargetNames = {
  unit: Map<string, string>;
  role: Map<string, string>;
  people: Record<string, string>;
};

export function targetView(t: ReachTarget, names: TargetNames) {
  const name =
    t.type === "unit"
      ? (names.unit.get(t.id) ?? "подразделение удалено")
      : t.type === "role"
        ? (names.role.get(t.id) ?? "роль удалена")
        : (names.people[t.id] ?? "Сотрудник");
  return { type: t.type, id: t.id, name };
}

export const targetUserIds = (lists: (ReachTarget[] | null | undefined)[]) =>
  lists.flatMap((list) => (list ?? []).filter((t) => t.type === "user").map((t) => t.id));
