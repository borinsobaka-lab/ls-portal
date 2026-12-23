/**
 * Список людей для выбора (`components/people/people-picker.tsx`): поиск,
 * фильтр по оргструктуре и число людей в подразделениях. Без React; тест —
 * people-pick.test.ts.
 */
import {
  matchPerson,
  unitChildren,
  unitWithDescendants,
  type CompanyPerson,
  type CompanyUnit,
} from "@/lib/company";

/**
 * Свой список кандидатов (доступы, «Академия», аналитика). Подпись, аватарка
 * и подразделения, если их нет, берутся из справочника «Компании».
 */
export type PickPerson = {
  user_id: string;
  full_name: string;
  avatar_url?: string | null;
  /** Строка под именем; нет — должность, город, подразделение из справочника. */
  subtitle?: string | null;
  /** Ещё слова для поиска (почта, телефон). */
  search?: string;
  /** Заголовок группы («С доступом к базе») — группы идут в порядке списка. */
  group?: string;
};

export type PickRow = {
  user_id: string;
  full_name: string;
  avatar_url: string | null;
  subtitle: string;
  group?: string;
  unitIds: string[];
  match: (query: string) => boolean;
};

const norm = (s: string) => s.toLowerCase().replace(/ё/g, "е");

/**
 * Подпись человека в списке: должность, город, подразделение. Город — только у
 * тех, у кого он один-два (собственник, сотрудник клуба): у сотрудника УК с
 * ролью во всех клубах первый попавшийся город сбивал с толку.
 */
function personSubtitle(p: CompanyPerson): string {
  const city = p.cities.length > 0 && p.cities.length <= 2 ? p.cities.join(", ") : null;
  return [p.position_name, city, p.units[0]?.name].filter(Boolean).join(" · ");
}

/** Кандидаты строками: из справочника или из своего списка поверх него. */
export function pickRows(company: CompanyPerson[], people?: PickPerson[]): PickRow[] {
  const fromCompany = (p: CompanyPerson): PickRow => ({
    user_id: p.user_id,
    full_name: p.full_name,
    avatar_url: p.avatar_url,
    subtitle: personSubtitle(p),
    unitIds: p.units.map((u) => u.id),
    match: (q) => matchPerson(p, q),
  });
  if (!people) return company.map(fromCompany);
  const byId = new Map(company.map((p) => [p.user_id, p]));
  // Кандидат без id (таргетолог «Аналитики» — это ФИО): ищем по имени.
  const byName = new Map(company.map((p) => [p.full_name, p]));
  return people.map((p) => {
    const c = byId.get(p.user_id) ?? byName.get(p.full_name);
    const own = norm(`${p.full_name} ${p.subtitle ?? ""} ${p.search ?? ""}`);
    return {
      user_id: p.user_id,
      full_name: p.full_name,
      avatar_url: p.avatar_url ?? c?.avatar_url ?? null,
      subtitle: p.subtitle ?? (c ? personSubtitle(c) : ""),
      group: p.group,
      unitIds: c?.units.map((u) => u.id) ?? [],
      match: (q) =>
        norm(q)
          .split(/\s+/)
          .every((w) => own.includes(w)) ||
        (!!c && matchPerson(c, q)),
    };
  });
}

export type UnitOption = { id: string; name: string; depth: number; count: number };

/** Дерево подразделений с числом кандидатов (вместе с нижними); пустых нет. */
export function unitOptions(units: CompanyUnit[], rows: PickRow[]): UnitOption[] {
  const children = unitChildren(units);
  const people = new Map<string, Set<string>>();
  for (const r of rows)
    for (const id of r.unitIds) {
      if (!people.has(id)) people.set(id, new Set());
      people.get(id)!.add(r.user_id);
    }
  const out: UnitOption[] = [];
  const walk = (parent: string | null, depth: number): Set<string> => {
    const all = new Set<string>();
    for (const u of children.get(parent) ?? []) {
      const at = out.length;
      out.push({ id: u.id, name: u.name, depth, count: 0 });
      const inside = walk(u.id, depth + 1);
      for (const id of people.get(u.id) ?? []) inside.add(id);
      if (inside.size === 0) out.splice(at);
      else out[at].count = inside.size;
      for (const id of inside) all.add(id);
    }
    return all;
  };
  walk(null, 0);
  return out;
}

/** Фильтр «Без подразделения». */
export const NO_UNIT = "no-unit";

export function filterRows(
  rows: PickRow[],
  units: CompanyUnit[],
  { query, unit, exclude }: { query: string; unit: string | null; exclude?: string[] },
): PickRow[] {
  const q = query.trim();
  const out = new Set(exclude);
  const scope = unit && unit !== NO_UNIT ? unitWithDescendants(unitChildren(units), unit) : null;
  return rows.filter(
    (r) =>
      !out.has(r.user_id) &&
      (!q || r.match(q)) &&
      (unit !== NO_UNIT || r.unitIds.length === 0) &&
      (!scope || r.unitIds.some((id) => scope.has(id))),
  );
}
