/**
 * «Итоговые права» в карточке пользователя: какие разделы портала человек
 * видит и какие подразделы внутри каждого. Считается из итога пересчёта прав
 * (access_user_rights.effective) теми же правилами, что рейка и меню
 * (canOpenPath, lib/nav-sections.ts) — чужой человек смотрится «как его
 * видит портал». Модуль без React и запросов (+ тест).
 */
import type { AdminAccess, AdminSectionKey, ClubSectionKey } from "@/lib/admin-access";
import type { AccessRight } from "@/lib/access/logic";
import { AN_REPORTS, type AnMe, type AnReport } from "@/lib/analytics/access";
import type { Effective } from "@/lib/access/types";
import {
  ACADEMY_ITEMS,
  ADMIN_SECTIONS,
  ANALYTICS_GROUPS,
  CLUB_GROUPS,
  COMPANY_ITEMS,
  DASHBOARD_ITEMS,
  KB_URL,
  MANAGE_GROUPS,
  MOBILE_APP_ITEMS,
  NOTIFICATIONS_ITEMS,
  SECTIONS,
  STAFF_NAV_ITEM,
  canOpenPath,
  hasAcademyRight,
  type RailSection,
} from "@/lib/nav-sections";

export type PortalSubsection = {
  title: string;
  /** Подгруппа меню («1С · Lady Stretch», «Пользователи и роли»). */
  group?: string;
  /** Пояснение: уровень базы знаний, «если назначен курс». */
  note?: string;
};

export type PortalSection = {
  key: RailSection["key"];
  title: string;
  /** null — открыты все подразделы раздела. */
  items: PortalSubsection[] | null;
  /** Пояснение к разделу целиком. */
  note?: string;
};

const FB_REPORTS: AnReport[] = [
  "fb.revenue",
  "fb.marketing",
  "fb.sales",
  "fb.attendance",
  "fb.trials",
  "fb.mycity",
];

/**
 * «Аналитика» человека — правила an_me_for в базе, по его сетевым правам.
 * Без сведений, которых в итоге прав нет: города партнёра без права
 * «Партнёр» и назначенные студии «Мой город · FitBase» не учитываются.
 */
export function anMeFromRights(rights: string[]): AnMe {
  const has = (r: string) => rights.includes(r);
  const admin = has("an.admin") || has("portal.admin");
  const granted = AN_REPORTS.filter((r) => has(`an.${r}`));
  const partner = !admin && has("an.partner");
  const targetologist = !admin && has("an.targetologist");
  let reports: AnReport[];
  if (admin) reports = [...AN_REPORTS];
  else if (targetologist)
    reports = [...new Set<AnReport>(["vk.register", "mkt.ls", "mkt.lj", ...granted])];
  else if (partner)
    reports = [
      ...new Set<AnReport>([
        "onec.mycity",
        ...granted.filter((g) => ["mkt.ls", "mkt.lj", "reviews", ...FB_REPORTS].includes(g)),
      ]),
    ];
  else reports = granted;
  const inbox = admin || has("an.inbox");
  return {
    visible: admin || reports.length > 0 || inbox,
    admin,
    reports,
    partnerCities: partner ? [] : null,
    targetologist: targetologist ? "" : null,
    inbox,
  };
}

/** Права человека в том виде, в каком их читают рейка и меню. */
function accessFromEffective(e: Effective, hq: boolean): AdminAccess {
  const rights = (e.rights ?? []) as AccessRight[];
  const superadmin = rights.includes("portal.admin" as AccessRight);
  const kbAdmin = superadmin || rights.includes("kb.admin" as AccessRight);
  const acadAdmin = superadmin || rights.includes("academy.admin" as AccessRight);
  const studios: AdminAccess["studios"] = {};
  for (const [id, s] of Object.entries(e.studios ?? {})) {
    studios[id] = {
      owner: s.tier === "owner",
      sections: s.sections as ClubSectionKey[] | null,
    };
  }
  return {
    rights,
    // Сотруднику управляющей компании подключение агентов открыто без права.
    agents: hq,
    kbAdmin,
    kb: e.kb ?? {},
    manageAll: !!e.manage?.all || superadmin,
    manageStudioIds: e.manage?.studios ?? [],
    rail: superadmin ? null : ((e.rails ?? null) as AdminSectionKey[] | null),
    studios,
    academy: {
      is_admin: acadAdmin,
      can_create: acadAdmin || !!e.academy?.create,
      can_review: acadAdmin || !!e.academy?.review,
      // Назначенных курсов в итоге прав нет — «Мои курсы» подписаны отдельно.
      my_courses: 0,
      my_open: 0,
      to_review: 0,
      new_completions: 0,
    },
    analytics: anMeFromRights(rights),
  };
}

const plain = (s: string) => s.replace(/\u00AD/g, "");

/** Подразделы раздела (url + подпись + группа меню). */
function sectionItems(
  key: RailSection["key"],
): { title: string; url: string; group?: string }[] | null {
  switch (key) {
    case "club":
      return [
        ...CLUB_GROUPS.flatMap((g) =>
          g.items.map((i) => ({ title: i.title, url: i.url, group: g.label })),
        ),
        { title: STAFF_NAV_ITEM.title, url: STAFF_NAV_ITEM.url },
      ];
    case "dashboard":
      return DASHBOARD_ITEMS.map((i) => ({ title: i.title, url: i.url }));
    case "app":
      return MOBILE_APP_ITEMS.map((i) => ({ title: i.title, url: i.url }));
    case "analytics":
      return ANALYTICS_GROUPS.flatMap((g) =>
        g.items.map((i) => ({ title: i.title, url: i.url, group: g.label })),
      );
    case "academy":
      return ACADEMY_ITEMS.map((i) => ({ title: i.title, url: i.url }));
    case "company":
      return COMPANY_ITEMS.map((i) => ({ title: i.title, url: i.url }));
    case "notifications":
      return NOTIFICATIONS_ITEMS.map((i) => ({ title: i.title, url: i.url }));
    case "manage":
      return MANAGE_GROUPS.flatMap((g) =>
        g.items.map((i) => ({ title: i.title, url: i.url, group: g.label })),
      );
    default:
      return null;
  }
}

/**
 * Разделы портала, открытые человеку, с подразделами. Клуб — по любому из
 * его клубов (разделы клуба по клубам — в блоке «Клубы» рядом).
 * `kbBases` — названия баз знаний (id → название) для подразделов базы;
 * `hq` — человек с типом «Управляющая компания» (в итоге прав типа нет).
 */
export function portalSections(
  e: Effective,
  kbBases: Map<string, string>,
  hq = false,
): PortalSection[] {
  if (!e.portal) return [];
  const access = accessFromEffective(e, hq);
  const studioIds = Object.keys(access.studios);
  const canOpen = (url: string) =>
    (studioIds.length ? studioIds : [null]).some((id) => canOpenPath(access, id, url));
  const out: PortalSection[] = [];

  for (const section of [...SECTIONS, ...ADMIN_SECTIONS]) {
    const title = plain(section.fullTitle?.split(" — ")[0] ?? section.title);

    if (section.key === "kb") {
      const bases = access.kbAdmin
        ? [...kbBases.keys()]
        : Object.keys(access.kb ?? {}).filter((id) => canOpenPath(access, null, `${KB_URL}/${id}`));
      if (!bases.length) continue;
      out.push({
        key: "kb",
        title,
        note: access.kbAdmin ? "все базы — администратор баз знаний" : undefined,
        items: bases
          .map((id) => ({
            title: kbBases.get(id) ?? "База",
            note: access.kbAdmin || access.kb?.[id] === "edit" ? "правка" : "просмотр",
          }))
          .sort((a, b) => a.title.localeCompare(b.title, "ru")),
      });
      continue;
    }

    if (section.key === "academy") {
      const team = hasAcademyRight(access, "team");
      const items = ACADEMY_ITEMS.filter((i) => i.need !== "any" && canOpen(i.url)).map((i) => ({
        title: i.title,
      }));
      out.push({
        key: "academy",
        title,
        note: team ? undefined : "только назначенные курсы — раздел виден, когда курс назначен",
        items: [{ title: "Мои курсы", note: team ? undefined : "если назначен курс" }, ...items],
      });
      continue;
    }

    const items = sectionItems(section.key);
    if (!items) {
      if (section.url && canOpen(section.url)) out.push({ key: section.key, title, items: null });
      continue;
    }
    // «Главная» аналитики открыта всем, у кого есть хоть что-то, — не подраздел.
    const own = section.key === "analytics" ? items.filter((i) => i.group !== "Аналитика") : items;
    const open = own.filter((i) => canOpen(i.url));
    if (!open.length) continue;
    out.push({
      key: section.key,
      title,
      items:
        open.length === own.length ? null : open.map((i) => ({ title: i.title, group: i.group })),
    });
  }
  return out;
}
