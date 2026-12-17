/**
 * Нижняя панель портала на телефоне (решение владельца 2026-12-17: до
 * разделов рейки не нужно тянуться к верху экрана). Пять кнопок: четыре
 * раздела и «Меню» — остальные разделы, кто вошёл и выход.
 *
 * Какие четыре раздела: у фокус-группы тестовых разделов — «Чаты»,
 * «Задачи», «Календарь», затем «База знаний»; у остальных — по тому же
 * порядку из открытых человеку разделов. Логика без React — здесь (+ тест),
 * вид — components/mobile-nav.tsx.
 */
import type { RailSectionKey } from "@/lib/nav-sections";

/** Порядок разделов в нижней панели: первые открытые встают на кнопки. */
export const BOTTOM_NAV_PRIORITY: RailSectionKey[] = [
  "chats",
  "tasks",
  "calendar",
  "kb",
  "academy",
  "analytics",
  "company",
  "notifications",
];

/** Сколько разделов на кнопках (пятая — «Меню»). */
export const BOTTOM_NAV_SLOTS = 4;

/**
 * Разделы на кнопках нижней панели — из открытых человеку (`visible`, в любом
 * порядке), не больше четырёх.
 */
export function bottomNavKeys(visible: Iterable<RailSectionKey>): RailSectionKey[] {
  const open = new Set(visible);
  return BOTTOM_NAV_PRIORITY.filter((key) => open.has(key)).slice(0, BOTTOM_NAV_SLOTS);
}

/** Разделы шторки «Меню»: открытые, которых нет на кнопках, — в порядке рейки. */
export function moreNavKeys(
  visibleInRailOrder: RailSectionKey[],
  onBar: RailSectionKey[],
): RailSectionKey[] {
  const bar = new Set(onBar);
  return visibleInRailOrder.filter((key) => !bar.has(key));
}

/**
 * Что делает нажатие на кнопку раздела: другой раздел — перейти в него;
 * раздел, в котором человек уже стоит, — открыть меню раздела (папки чатов,
 * дерево базы знаний…), как повторное нажатие на вкладку в приложениях.
 */
export function bottomNavTapAction(
  key: RailSectionKey,
  current: RailSectionKey,
): "navigate" | "section-menu" {
  return key === current ? "section-menu" : "navigate";
}

/**
 * Поле ввода текста — пока в нём курсор, нижняя панель прячется: на телефоне
 * над клавиатурой она съедала бы место у поля.
 */
export function isTextEntry(
  el: {
    tagName?: string;
    type?: string;
    isContentEditable?: boolean;
  } | null,
): boolean {
  if (!el) return false;
  if (el.isContentEditable) return true;
  const tag = (el.tagName ?? "").toLowerCase();
  if (tag === "textarea") return true;
  if (tag !== "input") return false;
  const type = (el.type ?? "text").toLowerCase();
  return ![
    "checkbox",
    "radio",
    "button",
    "submit",
    "reset",
    "file",
    "range",
    "color",
    "image",
    "hidden",
  ].includes(type);
}
