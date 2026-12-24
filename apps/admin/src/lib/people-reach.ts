/**
 * «Кому можно» (решение владельца 2026-12-24, ACCESS.md): кого человек видит,
 * кому пишет, ставит задачи, зовёт на встречи. Решает база
 * (db/migrations/2026-12-24_zzzzzzz_people_reach.sql): справочник
 * `company_people` отдаёт готовые отметки, здесь — выбор по ним и тексты.
 * Без React; тест — people-reach.test.ts.
 */
import type { CompanyPerson } from "@/lib/company";

/** Вид настройки: у роли — разрешение, у человека — запрет. */
export type ReachKind = "see" | "message" | "task" | "meet";
/** Для чего выбирают людей; watch — наблюдатель задачи, участник проекта. */
export type Reach = ReachKind | "watch";

export const REACH_KINDS: ReachKind[] = ["see", "message", "task", "meet"];

export type ReachTarget = { type: "role" | "unit" | "user"; id: string };
/** null — роль на этот вид не влияет. */
export type ReachRule = { mode: "all" | "list" | null; targets: ReachTarget[] };
export type RoleReach = Record<ReachKind, ReachRule>;
export type UserDeny = Record<ReachKind, ReachTarget[]>;

export const targetKey = (t: ReachTarget) => `${t.type}:${t.id}`;

export const EMPTY_REACH: RoleReach = {
  see: { mode: null, targets: [] },
  message: { mode: null, targets: [] },
  task: { mode: null, targets: [] },
  meet: { mode: null, targets: [] },
};

/** Одинаковы ли настройки (порядок целей не важен). */
export function sameReach(a: RoleReach, b: RoleReach): boolean {
  const flat = (r: ReachRule) =>
    `${r.mode}|${r.mode === "list" ? r.targets.map(targetKey).sort().join() : ""}`;
  return REACH_KINDS.every((k) => flat(a[k]) === flat(b[k]));
}

export type DenyRow = { target: ReachTarget; kinds: Set<ReachKind> };

/** Запреты строками «кого × что нельзя» — и обратно. */
export function denyRows(deny: UserDeny): DenyRow[] {
  const rows = new Map<string, DenyRow>();
  for (const kind of REACH_KINDS)
    for (const target of deny[kind] ?? []) {
      const key = targetKey(target);
      if (!rows.has(key)) rows.set(key, { target, kinds: new Set() });
      rows.get(key)!.kinds.add(kind);
    }
  return [...rows.values()];
}

export function denyFromRows(rows: DenyRow[]): UserDeny {
  const out: UserDeny = { see: [], message: [], task: [], meet: [] };
  for (const r of rows) for (const k of r.kinds) out[k].push(r.target);
  return out;
}

type Flags = Pick<CompanyPerson, "visible" | "can_message" | "can_task" | "can_watch" | "can_meet">;

export function canReach(p: Flags, reach: Reach): boolean {
  if (reach === "see") return p.visible;
  if (reach === "message") return p.can_message;
  if (reach === "task") return p.can_task;
  if (reach === "watch") return p.can_watch;
  return p.can_meet;
}

/** Кого показывать, когда выбирают не для действия (фильтр, поиск). */
export function knownPerson(p: Flags): boolean {
  return p.visible || p.can_message || p.can_task || p.can_meet;
}

/** «Показаны только те, …» — когда часть людей скрыта правилами. */
export const REACH_NOTE: Record<Reach, string> = {
  see: "Показаны только те, кого вы видите на портале",
  message: "Показаны только те, кому вам можно писать и кого можно добавлять в чаты",
  task: "Показаны только те, кому вам можно ставить задачи",
  watch: "Показаны только те, кого вам можно добавить",
  meet: "Показаны только те, кого вам можно звать на встречи",
};

/** Почему человек из сохранённого списка здесь недоступен. */
export const REACH_DENIED: Record<Reach, string> = {
  see: "Вы его не видите",
  message: "Писать нельзя",
  task: "Ставить задачи нельзя",
  watch: "Добавить нельзя",
  meet: "Звать на встречи нельзя",
};

/**
 * Отказ базы словами: reach_message / reach_task / reach_meet, в detail —
 * имена. Прочие ошибки — null.
 */
export function reachErrorText(message: string, detail?: string | null): string | null {
  const who = detail ? `: ${detail}` : "";
  if (message.includes("reach_message"))
    return `Этим людям вам нельзя писать и добавлять их в чаты${who}`;
  if (message.includes("reach_task")) return `Этим людям вам нельзя ставить задачи${who}`;
  if (message.includes("reach_meet")) return `Этих людей вам нельзя звать на встречи${who}`;
  if (message.includes("reach_too_many")) return "В одной настройке — не больше 1000 строк";
  if (message.includes("reach_invalid")) return "Проверьте настройку «Кому можно»";
  return null;
}
