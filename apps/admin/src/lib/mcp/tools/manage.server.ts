import { z } from "zod/v4";

import {
  MEMBER_ROLE_LABEL,
  realEmail,
  STATUS_LABEL,
  TIER_LABEL,
  unitSubtree,
  USER_TYPE_LABEL,
  USER_TYPES,
  userStatus,
} from "@/lib/access/logic";
import type {
  Effective,
  ExplainRow,
  PermissionDef,
  PortalUserCard,
  PortalUserRow,
} from "@/lib/access/types";
import { isHiddenPermission } from "@/lib/launch";
import type { ReachKind, UserDeny } from "@/lib/people-reach";

import { zonedIso } from "../time";
import { defineTool, ToolError, zDate, zId, zLimit, type ToolContext, type ToolDef } from "../tool";
import {
  fitRows,
  levelLabel,
  loadCatalog,
  loadKbBaseNames,
  loadOwners,
  loadPositions,
  loadRoleNames,
  loadStudios,
  loadBrands,
  loadUnits,
  nameMap,
  named,
  pageInfo,
  permissionsView,
  REACH_KINDS,
  REACH_TITLE,
  scopeView,
  SELF_LOCKED,
  selfLockedFields,
  targetUserIds,
  targetView,
  type TargetNames,
  toRolePerms,
  USERS_RIGHTS,
  validityView,
  VIEW_RIGHTS,
  zPermission,
  zReachTargets,
} from "./manage-common.server";
import { MANAGE_PORTAL_TOOLS } from "./manage-portal.server";
import { MANAGE_ROLE_TOOLS } from "./manage-roles.server";
import { MANAGE_STRUCTURE_TOOLS } from "./manage-structure.server";

/**
 * «Управление» → «Пользователи»: люди портала, их карточка, данные, блокировка,
 * личные права и личные запреты. Те же RPC, что у страницы `/access`
 * (`lib/access/data.ts`); права проверяет база (ACCESS.md). Роли и назначения —
 * `manage-roles.server.ts`, оргструктура и сеть клубов —
 * `manage-structure.server.ts`, журнал, базы знаний и «Портал» —
 * `manage-portal.server.ts`.
 *
 * Нет и не будет (MCP.md, решение 8): создание человека, смена почты, логин и
 * пароль, аватарка, «Убрать из портала» — это серверные функции с
 * service-ключом (`lib/access.functions.ts`).
 */

const STATUSES = ["active", "invited", "no_roles", "expired", "blocked"] as const;
const STATUS_HELP =
  "Статусы: active — активен, invited — роли есть, но ещё не входил, no_roles — без ролей (войти не может), expired — прошла дата «Доступ до», blocked — заблокирован.";
const TYPE_HELP =
  "Типы: hq — управляющая компания, partner — партнёр (франчайзи), studio — сотрудник клуба, contractor — подрядчик, service — служебный.";

const zUser = zId("id человека — из manage_users_list или people_find");
const norm = (v: string) => v.toLowerCase().replace(/ё/g, "е");
const today = (tz: string) => (zonedIso(new Date(), tz) ?? new Date().toISOString()).slice(0, 10);

type UserReach = {
  can_edit: boolean;
  superadmin: boolean;
  deny: UserDeny;
  people: number;
  result: Record<ReachKind, { limited: boolean; count: number }>;
};

// ================================================================ список

const list = defineTool({
  name: "manage_users_list",
  section: "manage",
  title: "Пользователи портала",
  description: `Люди портала — страница «Управление» → «Пользователи»: сотрудники управляющей компании, партнёры,
    сотрудники клубов. Управляющему пользователями в своих клубах видны люди его клубов и те, кого он завёл.
    В строке — id, имя, почта, телефон, тип, должность, статус, «Доступ до», последний вход, подразделения, действующие
    роли (и полученные через подразделение или должность), клубы собственника, can_manage — может ли сотрудник
    управлять этим человеком. ${STATUS_HELP} Подробно об одном человеке — manage_user_get. Постранично: total, has_more,
    следующая страница — next_offset (длинная страница может вернуть меньше limit строк).`,
  rights: VIEW_RIGHTS,
  input: {
    query: z
      .string()
      .max(200)
      .optional()
      .describe(
        "Поиск: имя, почта, телефон, должность, подразделение, клуб собственника или его город; все слова должны встретиться",
      ),
    status: z.enum(STATUSES).optional().describe(STATUS_HELP),
    type: z
      .enum([...USER_TYPES, "none"])
      .optional()
      .describe(`${TYPE_HELP} none — тип не указан.`),
    role_id: zId("Только с этой действующей ролью (id из manage_roles_list)").optional(),
    unit_id: zId(
      "Только из этого подразделения и подразделений ниже (id из manage_units_tree)",
    ).optional(),
    position_id: zId("Только с этой должностью (id из manage_positions_list)").optional(),
    club_id: zId("Только с доступом к данным этого клуба (id из manage_network)").optional(),
    city: z.string().max(100).optional().describe("Город клубов собственника — точное название"),
    limit: zLimit(100, 50),
    offset: z.number().int().min(0).default(0).describe("Сколько строк пропустить"),
  },
  async run(a, ctx) {
    const [users, units, positions, roles, studios, owners, tz] = await Promise.all([
      ctx.rpc<PortalUserRow[]>("access_users"),
      loadUnits(ctx),
      loadPositions(ctx),
      loadRoleNames(ctx),
      loadStudios(ctx),
      loadOwners(ctx),
      ctx.timeZone(),
    ]);
    const unitName = nameMap(units, (u) => u.name);
    const positionName = nameMap(positions, (p) => p.name);
    const roleName = nameMap(roles, (r) => r.name);
    const club = new Map(studios.map((s) => [s.id, s]));
    const owned = new Map<string, { name: string; city: string | null }[]>();
    for (const o of owners) {
      const s = club.get(o.studio_id);
      if (s)
        owned.set(o.user_id, [...(owned.get(o.user_id) ?? []), { name: s.name, city: s.city }]);
    }
    const day = today(tz);
    const words = norm(a.query ?? "")
      .split(/\s+/)
      .filter(Boolean);
    const inUnits = a.unit_id ? unitSubtree(units, a.unit_id) : null;
    const found = (users ?? []).filter((u) => {
      const clubs = owned.get(u.user_id) ?? [];
      if (words.length) {
        const text = norm(
          [
            u.full_name,
            realEmail(u.email),
            u.phone,
            u.position_id ? positionName.get(u.position_id) : null,
            u.user_type ? USER_TYPE_LABEL[u.user_type] : null,
            ...u.units.map((m) => unitName.get(m.unit_id)),
            ...clubs.flatMap((c) => [c.name, c.city]),
          ]
            .filter(Boolean)
            .join(" "),
        );
        if (!words.every((w) => text.includes(w))) return false;
      }
      if (a.city && !clubs.some((c) => c.city?.trim() === a.city?.trim())) return false;
      if (a.club_id && !u.studio_ids.includes(a.club_id)) return false;
      if (a.role_id && !u.roles.some((r) => r.role_id === a.role_id)) return false;
      if (inUnits && !u.units.some((m) => inUnits.has(m.unit_id))) return false;
      if (a.position_id && u.position_id !== a.position_id) return false;
      if (a.status && userStatus(u, day) !== a.status) return false;
      if (a.type && (u.user_type ?? "none") !== a.type) return false;
      return true;
    });
    // Строки, что помещаются в ответ: остальные — следующей страницей.
    const page = fitRows(
      found.slice(a.offset, a.offset + a.limit).map((u) => ({
        id: u.user_id,
        name: u.full_name || realEmail(u.email) || "Без имени",
        email: realEmail(u.email),
        phone: u.phone,
        type: u.user_type ? USER_TYPE_LABEL[u.user_type] : undefined,
        position: u.position_id ? positionName.get(u.position_id) : undefined,
        status: STATUS_LABEL[userStatus(u, day)],
        access_until: u.access_until,
        last_sign_in: zonedIso(u.last_sign_in_at, tz),
        units: u.units.map(
          (m) =>
            `${unitName.get(m.unit_id) ?? "—"} (${MEMBER_ROLE_LABEL[m.member_role].toLowerCase()})`,
        ),
        roles: u.roles
          .filter((r) => !r.personal)
          .map(
            (r) =>
              (roleName.get(r.role_id) ?? "роль") +
              (r.subject_type === "unit"
                ? " (через подразделение)"
                : r.subject_type === "position"
                  ? " (по должности)"
                  : ""),
          ),
        personal_rights: u.roles.some((r) => r.personal) || undefined,
        owned_clubs: (owned.get(u.user_id) ?? []).map((c) =>
          c.city ? `${c.name} (${c.city})` : c.name,
        ),
        data_clubs: u.studio_ids.length || undefined,
        can_manage: u.can_manage,
        url: ctx.link(`/access/users/${u.user_id}`),
      })),
    );
    return { ...pageInfo(found.length, a.offset, page.length), users: page };
  },
});

// ================================================================ карточка

/** Итог прав человека словами — блок «Итоговые права» карточки. */
function effectiveView(
  card: PortalUserCard,
  catalog: PermissionDef[],
  studio: Map<string, string>,
  kbBase: Map<string, string>,
) {
  const e: Effective = card.effective ?? {};
  const label = new Map(catalog.map((p) => [p.key, p.label]));
  if (!e.portal) {
    return {
      portal_access: false,
      why:
        card.status === "blocked"
          ? "заблокирован — ничего не доступно"
          : e.active === false
            ? "срок доступа истёк — ничего не доступно"
            : "нет действующих ролей — вход в портал закрыт",
    };
  }
  const superadmin = !!e.rights?.includes("portal.admin");
  return {
    portal_access: true,
    superadmin: superadmin ? "суперадминистратор: всё во всех клубах и в портале" : undefined,
    clubs: Object.entries(e.studios ?? {}).map(([id, s]) => ({
      id,
      name: studio.get(id) ?? "клуб",
      level: TIER_LABEL[s.tier],
      sections:
        s.sections === null
          ? "все разделы"
          : s.sections.length
            ? s.sections.map((k) => label.get(`club.${k}`) ?? k)
            : "без разделов",
    })),
    manages_users: e.manage?.all
      ? "всеми"
      : e.manage?.studios.length
        ? e.manage.studios.map((id) => ({ id, name: studio.get(id) ?? "клуб" }))
        : undefined,
    knowledge_bases: e.rights?.includes("kb.admin")
      ? "все (администратор баз знаний)"
      : Object.entries(e.kb ?? {}).map(([id, lvl]) => ({
          id,
          title: kbBase.get(id) ?? "база",
          level: levelLabel(lvl),
        })),
    rights: (e.rights ?? [])
      .filter((r) => r !== "portal.admin" && !isHiddenPermission(r))
      .map((r) => ({ key: r, label: label.get(r) ?? r })),
  };
}

/** «Кому можно» человека: личные запреты и итог по всем ролям. */
function reachView(reach: UserReach, names: TargetNames) {
  const deny = reach.deny ?? { see: [], message: [], task: [], meet: [] };
  return {
    not_limited: reach.superadmin
      ? "суперадминистратор — правила и запреты не ограничивают"
      : undefined,
    people_on_portal: reach.people,
    result: REACH_KINDS.map((k) => ({
      kind: k,
      title: REACH_TITLE[k],
      available: reach.result?.[k]?.count,
      limited_by_roles: reach.result?.[k]?.limited || undefined,
    })),
    personal_denies: REACH_KINDS.flatMap((k) =>
      (deny[k] ?? []).length
        ? [{ kind: k, title: REACH_TITLE[k], denied: deny[k].map((t) => targetView(t, names)) }]
        : [],
    ),
  };
}

const statusOf = (card: PortalUserCard, tz: string) =>
  STATUS_LABEL[userStatus({ ...card, portal: !!card.effective?.portal }, today(tz))] ?? "—";

/** Короткий ответ после правки: данные человека без ролей, прав и «Кому можно». */
async function userBrief(ctx: ToolContext, userId: string) {
  const [card, tz] = await Promise.all([
    ctx.rpc<PortalUserCard>("access_user", { p_user: userId }),
    ctx.timeZone(),
  ]);
  const position = card.position_id
    ? (await loadPositions(ctx)).find((p) => p.id === card.position_id)
    : undefined;
  return {
    id: card.user_id,
    name: card.full_name || realEmail(card.email) || "Без имени",
    email: realEmail(card.email),
    phone: card.phone,
    type: card.user_type ? USER_TYPE_LABEL[card.user_type] : undefined,
    position: position ? { id: position.id, name: position.name } : undefined,
    status: statusOf(card, tz),
    blocked_reason: card.blocked_reason,
    access_until: card.access_until,
    note: card.note,
    url: ctx.link(`/access/users/${card.user_id}`),
  };
}

async function userCard(ctx: ToolContext, userId: string, sources: boolean) {
  const [card, explain, reach, units, positions, roles, studios, brands, owners, catalog, bases] =
    await Promise.all([
      ctx.rpc<PortalUserCard>("access_user", { p_user: userId }),
      ctx.rpc<ExplainRow[]>("access_explain", { p_user: userId }),
      ctx.rpc<UserReach>("access_user_reach_get", { p_user: userId }),
      loadUnits(ctx),
      loadPositions(ctx),
      loadRoleNames(ctx),
      loadStudios(ctx),
      loadBrands(ctx),
      loadOwners(ctx),
      loadCatalog(ctx),
      loadKbBaseNames(ctx),
    ]);
  const deny = reach?.deny ?? { see: [], message: [], task: [], meet: [] };
  const [people, tz] = await Promise.all([
    ctx.people(targetUserIds(REACH_KINDS.map((k) => deny[k]))),
    ctx.timeZone(),
  ]);
  const unitName = nameMap(units, (u) => u.name);
  const positionName = nameMap(positions, (p) => p.name);
  const roleName = nameMap(roles, (r) => r.name);
  const studioName = nameMap(studios, (s) => s.name);
  const brandName = nameMap(brands, (b) => b.name);
  const kbBase = nameMap(bases, (b) => b.title);
  const scopeNames = { studio: studioName, brand: brandName };
  const targetNames = { unit: unitName, role: roleName, people };

  // Роли, полученные не лично: через подразделение или должность (access_explain).
  const inherited = new Map<string, ExplainRow>();
  for (const row of explain ?? []) {
    if (row.subject_type !== "user" && !inherited.has(row.assignment_id))
      inherited.set(row.assignment_id, row);
  }
  const rightSources = () => {
    const byRight = new Map<
      string,
      { perm_key: string; target_id: string | null; level: string; from: Set<string> }
    >();
    for (const row of explain ?? []) {
      if (!row.perm_key || isHiddenPermission(row.perm_key)) continue;
      const key = `${row.perm_key}|${row.target_id ?? ""}|${row.level ?? "on"}`;
      if (!byRight.has(key))
        byRight.set(key, {
          perm_key: row.perm_key,
          target_id: row.target_id,
          level: row.level ?? "on",
          from: new Set(),
        });
      byRight
        .get(key)!
        .from.add(row.personal ? "Личные права" : `${row.role_name} — ${row.via.toLowerCase()}`);
    }
    const label = new Map(catalog.map((p) => [p.key, p.label]));
    return [...byRight.values()].map((r) => ({
      key: r.perm_key,
      label: label.get(r.perm_key) ?? r.perm_key,
      level: r.level === "on" ? undefined : levelLabel(r.level),
      kb_base: r.target_id ? (kbBase.get(r.target_id) ?? "база") : undefined,
      from: [...r.from],
    }));
  };

  return {
    id: card.user_id,
    name: card.full_name || realEmail(card.email) || "Без имени",
    email: realEmail(card.email) ?? "без почты",
    phone: card.phone,
    type: card.user_type
      ? { key: card.user_type, label: USER_TYPE_LABEL[card.user_type] }
      : undefined,
    position: named(card.position_id, positionName),
    status: statusOf(card, tz),
    blocked: card.status === "blocked" || undefined,
    blocked_at: zonedIso(card.blocked_at, tz),
    blocked_reason: card.blocked_reason,
    access_until: card.access_until,
    note: card.note,
    added_at: zonedIso(card.created_at, tz),
    added_by: card.created_by_name,
    last_sign_in: zonedIso(card.last_sign_in_at, tz),
    can_manage: card.can_manage,
    units: card.units.map((m) => ({
      id: m.unit_id,
      name: unitName.get(m.unit_id) ?? "—",
      role: MEMBER_ROLE_LABEL[m.member_role].toLowerCase(),
    })),
    owned_clubs: owners
      .filter((o) => o.user_id === card.user_id)
      .map((o) => ({ id: o.studio_id, name: studioName.get(o.studio_id) ?? "клуб" })),
    // Свои назначения: их меняют и снимают manage_assignment_update / manage_assignment_remove.
    roles: card.assignments.map((x) => ({
      assignment_id: x.id,
      role: named(x.role_id, roleName, "роль"),
      scope: scopeView(x, scopeNames),
      ...validityView(x, tz),
      active: x.active ?? undefined,
      note: x.note,
      assigned_by: x.created_by_name,
    })),
    inherited_roles: [...inherited.values()].map((x) => ({
      assignment_id: x.assignment_id,
      role: { id: x.role_id, name: x.role_name },
      via: x.via,
      scope: scopeView(x, scopeNames),
      ...validityView(x, tz),
    })),
    personal_rights: permissionsView(card.personal ?? [], catalog, kbBase).flatMap((b) => b.rights),
    effective: effectiveView(card, catalog, studioName, kbBase),
    right_sources: sources ? rightSources() : undefined,
    // «Кому можно»: личные запреты и итог по всем ролям.
    reach: reach ? reachView(reach, targetNames) : undefined,
    url: ctx.link(`/access/users/${card.user_id}`),
  };
}

const get = defineTool({
  name: "manage_user_get",
  section: "manage",
  title: "Карточка пользователя",
  description: `Карточка человека портала: данные (тип, должность, статус, «Доступ до», заметка, кто и когда добавил,
    последний вход), подразделения, клубы собственника, роли — свои назначения с областью и сроком (assignment_id — для
    manage_assignment_update и manage_assignment_remove) и полученные через подразделение или должность
    (inherited_roles: снимаются выходом из подразделения или сменой должности), личные права, итоговые права
    (effective: клубы с уровнем и разделами, базы знаний, сетевые права, кем управляет), «Кому можно» — личные запреты
    и скольким людям он может писать, ставить задачи, кого видит и зовёт на встречи. sources = true — ещё и «откуда
    права»: по каждому праву, какие роли его дают.`,
  rights: VIEW_RIGHTS,
  input: {
    user_id: zUser,
    sources: z
      .boolean()
      .default(false)
      .describe("Показать, из каких ролей и назначений пришло каждое право (right_sources)"),
  },
  async run(a, ctx) {
    return userCard(ctx, a.user_id, a.sources);
  },
});

const reachPeople = defineTool({
  name: "manage_user_reach_people",
  section: "manage",
  title: "Кому пользователю можно",
  description: `Итог «Кому можно» по всем ролям и личным запретам человека: список людей портала, которых он видит
    (kind = see), которым пишет и звонит (message), ставит задачи (task) или которых зовёт на встречи (meet). Сколько
    их всего — manage_user_get (reach). Постранично.`,
  rights: VIEW_RIGHTS,
  input: {
    user_id: zUser,
    kind: z
      .enum(["see", "message", "task", "meet"])
      .describe(
        "see — кого видит, message — кому пишет, task — кому ставит задачи, meet — встречи",
      ),
    limit: zLimit(500, 100),
    offset: z.number().int().min(0).default(0).describe("Сколько строк пропустить"),
  },
  async run(a, ctx) {
    const ids =
      (await ctx.rpc<string[]>("access_user_reach_people", {
        p_user: a.user_id,
        p_kind: a.kind,
      })) ?? [];
    const names = await ctx.people(ids);
    const sorted = ids
      .map((id) => ({ id, name: names[id] ?? "Сотрудник" }))
      .sort((x, y) => x.name.localeCompare(y.name, "ru"));
    const page = sorted.slice(a.offset, a.offset + a.limit);
    return {
      kind: REACH_TITLE[a.kind],
      ...pageInfo(sorted.length, a.offset, page.length),
      people: page,
    };
  },
});

// ================================================================ действия

const update = defineTool({
  name: "manage_user_update",
  section: "manage",
  title: "Изменить данные пользователя",
  description: `Меняет данные человека портала — кнопка «Изменить» в карточке: фамилию и имя, телефон, тип, должность,
    «Доступ до» (после этой даты доступ выключится сам), заметку. Передавайте только то, что меняется; null у должности
    и «Доступа до» — убрать. Тип, должность и «Доступ до» у самого себя меняет только суперадминистратор. Должность, с
    которой человек получит роли, ставит тот, кто мог бы выдать их сам; тип hq — администратор всех пользователей. Почта,
    логин и пароль, аватарка и добавление нового человека — только в портале. ${TYPE_HELP} Возвращает данные после
    правки (роли и права — manage_user_get).`,
  write: true,
  idempotent: true,
  rights: USERS_RIGHTS,
  input: {
    user_id: zUser,
    last_name: z
      .string()
      .min(1)
      .max(100)
      .optional()
      .describe("Фамилия (только вместе с first_name)"),
    first_name: z.string().min(1).max(100).optional().describe("Имя (только вместе с last_name)"),
    phone: z.string().max(40).optional().describe("Телефон; пустая строка — убрать"),
    type: z.enum(USER_TYPES).nullable().optional().describe(`${TYPE_HELP} null — не указан`),
    position_id: zId("Должность (id из manage_positions_list)")
      .nullable()
      .optional()
      .describe("Должность — id из manage_positions_list; null — без должности"),
    access_until: zDate("«Доступ до» — последний день доступа")
      .nullable()
      .optional()
      .describe("«Доступ до» — дата ГГГГ-ММ-ДД, после неё доступ выключится; null — без срока"),
    note: z.string().max(2000).optional().describe("Заметка о человеке; пустая строка — убрать"),
  },
  async run(a, ctx) {
    if ((a.last_name === undefined) !== (a.first_name === undefined)) {
      throw new ToolError("Фамилию и имя передавайте вместе: last_name и first_name");
    }
    const p: Record<string, string> = {};
    if (a.last_name !== undefined && a.first_name !== undefined) {
      p.last_name = a.last_name;
      p.first_name = a.first_name;
    }
    if (a.phone !== undefined) p.phone = a.phone;
    if (a.type !== undefined) p.user_type = a.type ?? "";
    if (a.position_id !== undefined) p.position_id = a.position_id ?? "";
    if (a.access_until !== undefined) p.access_until = a.access_until ?? "";
    if (a.note !== undefined) p.note = a.note;
    if (Object.keys(p).length === 0) throw new ToolError("Не передано ни одного поля для правки");
    // У самого себя база эти поля молча не меняет (кроме суперадминистратора) — говорим об этом.
    const skipped =
      a.user_id === ctx.userId && !ctx.rights.includes("portal.admin") ? selfLockedFields(p) : [];
    for (const key of skipped) delete p[key];
    const warning = skipped.length
      ? `Не изменено: ${skipped.map((k) => SELF_LOCKED[k]).join(", ")} — у самого себя это меняет только суперадминистратор`
      : undefined;
    if (Object.keys(p).length === 0) throw new ToolError(warning ?? "Нечего менять");
    // Только человек портала: добавить нового этой же функцией базы агент не должен.
    await ctx.rpc<PortalUserCard>("access_user", { p_user: a.user_id });
    await ctx.rpc("access_user_save", { p_user: a.user_id, p });
    return { warning, updated: true, ...(await userBrief(ctx, a.user_id)) };
  },
});

const setStatus = defineTool({
  name: "manage_user_set_status",
  section: "manage",
  title: "Заблокировать или вернуть пользователя",
  description: `Блокирует человека (blocked) или возвращает доступ (active) — кнопки «Заблокировать» и «Разблокировать»
    в карточке. Заблокированный сразу теряет вход в портал, его роли и история сохраняются; ИИ-агенты, подключённые им,
    перестают работать. Себя заблокировать нельзя, последнего суперадминистратора — тоже. Возвращает новый статус.`,
  write: true,
  destructive: true,
  idempotent: true,
  rights: USERS_RIGHTS,
  input: {
    user_id: zUser,
    status: z
      .enum(["blocked", "active"])
      .describe("blocked — заблокировать, active — вернуть доступ"),
    reason: z.string().max(500).optional().describe("Причина блокировки — видна в карточке"),
  },
  async run(a, ctx) {
    await ctx.rpc("access_user_status", {
      p_user: a.user_id,
      p_status: a.status,
      p_reason: a.status === "blocked" ? (a.reason ?? null) : null,
    });
    const [card, tz] = await Promise.all([
      ctx.rpc<PortalUserCard>("access_user", { p_user: a.user_id }),
      ctx.timeZone(),
    ]);
    return {
      id: card.user_id,
      name: card.full_name,
      status: statusOf(card, tz),
      blocked_reason: card.blocked_reason,
      url: ctx.link(`/access/users/${card.user_id}`),
    };
  },
});

const personalRights = defineTool({
  name: "manage_user_personal_rights_set",
  section: "manage",
  title: "Личные права пользователя",
  description: `Задаёт личные права человека — исключения одному человеку поверх ролей (блок «Личные права» карточки).
    Список заменяет прежний целиком; пустой — убрать личные права. Только сетевые права (scope = network в
    manage_permissions_catalog): права «в клубе» выдаются ролью. Выдать можно только то, что есть у самого сотрудника.
    Права начинают действовать сразу. Возвращает личные права после правки.`,
  write: true,
  destructive: true,
  idempotent: true,
  rights: USERS_RIGHTS,
  input: {
    user_id: zUser,
    permissions: z
      .array(zPermission)
      .max(100)
      .describe("Полный список личных прав; [] — убрать все"),
  },
  async run(a, ctx) {
    const catalog = await loadCatalog(ctx);
    await ctx.rpc("access_personal_save", {
      p_user: a.user_id,
      p_perms: toRolePerms(a.permissions, catalog),
    });
    const [card, bases] = await Promise.all([
      ctx.rpc<PortalUserCard>("access_user", { p_user: a.user_id }),
      loadKbBaseNames(ctx),
    ]);
    return {
      id: card.user_id,
      name: card.full_name,
      personal_rights: permissionsView(
        card.personal ?? [],
        catalog,
        nameMap(bases, (b) => b.title),
      ).flatMap((b) => b.rights),
    };
  },
});

const denies = defineTool({
  name: "manage_user_denies_set",
  section: "manage",
  title: "Личные запреты «Кому можно»",
  description: `Личные запреты человека — блок «Кому можно» карточки: кого ему нельзя видеть (see), кому нельзя писать и
    звонить (message), ставить задачи (task), кого нельзя звать на встречи (meet). Запрет сильнее любой роли; цель —
    подразделение (вместе с нижними), роль или человек. Переданный вид заменяется целиком ([] — снять запреты этого
    вида), непереданные не меняются. Действует на новые действия: уже созданные чаты, задачи и встречи остаются.
    Суперадминистратора запреты не ограничивают. Возвращает запреты и итог после правки.`,
  write: true,
  idempotent: true,
  rights: USERS_RIGHTS,
  input: {
    user_id: zUser,
    see: zReachTargets
      .optional()
      .describe("Кого нельзя видеть (полная карточка и строка в «Компании»)"),
    message: zReachTargets
      .optional()
      .describe("Кому нельзя писать, звонить, кого нельзя добавлять в чаты"),
    task: zReachTargets.optional().describe("Кому нельзя ставить задачи"),
    meet: zReachTargets.optional().describe("Кого нельзя звать на встречи"),
  },
  async run(a, ctx) {
    const deny: Partial<UserDeny> = {};
    for (const kind of REACH_KINDS) {
      const targets = a[kind];
      if (targets !== undefined) deny[kind] = targets;
    }
    if (Object.keys(deny).length === 0) {
      throw new ToolError("Не передан ни один вид запрета: see, message, task или meet");
    }
    await ctx.rpc("access_user_reach_save", { p_user: a.user_id, p_deny: deny });
    // Короткий ответ: только «Кому можно» и названия целей, без всей карточки.
    const reach = await ctx.rpc<UserReach>("access_user_reach_get", { p_user: a.user_id });
    const targets = REACH_KINDS.flatMap((k) => reach?.deny?.[k] ?? []);
    const [units, roles, people] = await Promise.all([
      targets.some((t) => t.type === "unit") ? loadUnits(ctx) : [],
      targets.some((t) => t.type === "role") ? loadRoleNames(ctx) : [],
      ctx.people([a.user_id, ...targetUserIds([targets])]),
    ]);
    return {
      id: a.user_id,
      name: people[a.user_id] ?? "Сотрудник",
      reach: reach
        ? reachView(reach, {
            unit: nameMap(units, (u) => u.name),
            role: nameMap(roles, (r) => r.name),
            people,
          })
        : undefined,
      url: ctx.link(`/access/users/${a.user_id}`),
    };
  },
});

export const MANAGE_TOOLS: ToolDef[] = [
  list,
  get,
  reachPeople,
  update,
  setStatus,
  personalRights,
  denies,
  ...MANAGE_ROLE_TOOLS,
  ...MANAGE_STRUCTURE_TOOLS,
  ...MANAGE_PORTAL_TOOLS,
];
