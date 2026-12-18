/**
 * Фильтр ленты «Уведомлений» по видам (решение владельца 2026-12-18):
 * раздел целиком («Задачи» — все `task.*`) или один вид («Задача
 * просрочена»). Значение фильтра уходит в `notif_list(p_kinds)`: раздел —
 * первая часть вида (`task`), вид — ключ целиком (`task.overdue`); пусто —
 * все.
 */
import { NOTIF_KINDS } from "./kinds";

export type NotifKindFilterGroup = {
  /** Раздел: первая часть ключей вида («task»). */
  value: string;
  label: string;
  kinds: { value: string; label: string }[];
};

/** Разделы и виды для фильтра — в порядке настроек, без служебных. */
export function notifKindFilterGroups(): NotifKindFilterGroup[] {
  const groups: NotifKindFilterGroup[] = [];
  for (const kind of NOTIF_KINDS) {
    if (kind.hidden) continue;
    const value = kind.key.split(".")[0];
    let group = groups.find((g) => g.value === value);
    if (!group) {
      group = { value, label: kind.group, kinds: [] };
      groups.push(group);
    }
    group.kinds.push({ value: kind.key, label: kind.label });
  }
  return groups;
}

/** Значение фильтра, которого нет в списке (вид убрали), — «все». */
export function normalizeNotifKindFilter(value: string, groups = notifKindFilterGroups()): string {
  if (!value) return "";
  const known = groups.some((g) => g.value === value || g.kinds.some((k) => k.value === value));
  return known ? value : "";
}

/** Аргумент `p_kinds` для `notif_list`. */
export function notifKindsParam(value: string): string[] | null {
  return value ? [value] : null;
}

/** Подпись выбранного: «Задачи» или «Задачи: Задача просрочена». */
export function notifKindFilterLabel(value: string, groups = notifKindFilterGroups()): string {
  if (!value) return "Все виды";
  for (const g of groups) {
    if (g.value === value) return g.label;
    const kind = g.kinds.find((k) => k.value === value);
    if (kind) return `${g.label}: ${kind.label}`;
  }
  return "Все виды";
}
