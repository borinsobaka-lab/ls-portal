/**
 * Фильтр ленты «Уведомлений» — только разделы (решение владельца 2026-12-24:
 * список из всех видов никто не читает): «Чаты», «Задачи», «Календарь»,
 * «Аналитика», «Компания». Значение — первая часть вида (`task` — все
 * `task.*`), уходит в `notif_list(p_kinds)`; пусто — все.
 */
import { NOTIF_KINDS } from "./kinds";

export type NotifSectionFilter = {
  /** Первая часть ключей вида («task»). */
  value: string;
  label: string;
};

const sectionOf = (kind: string) => kind.split(".")[0];

/**
 * Разделы без своего пункта фильтра: редкие служебные уведомления портала
 * («К вашему аккаунту подключён ИИ-агент») и комментарии фокус-группы видны во «Всех».
 */
const UNFILTERED_SECTIONS: ReadonlySet<string> = new Set(["portal", "dev"]);

/** Разделы для фильтра — в порядке настроек, без служебных. */
export function notifSectionFilters(): NotifSectionFilter[] {
  const sections = new Map<string, NotifSectionFilter>();
  for (const kind of NOTIF_KINDS) {
    const value = sectionOf(kind.key);
    if (kind.hidden || UNFILTERED_SECTIONS.has(value)) continue;
    if (!sections.has(value)) sections.set(value, { value, label: kind.group });
  }
  return [...sections.values()];
}

/** Запомненный раньше отдельный вид («task.overdue») — его раздел; незнакомое — «все». */
export function normalizeNotifFilter(value: string, sections = notifSectionFilters()): string {
  const section = sectionOf(value);
  return sections.some((s) => s.value === section) ? section : "";
}

/** Аргумент `p_kinds` для `notif_list`. */
export function notifKindsParam(value: string): string[] | null {
  return value ? [value] : null;
}
