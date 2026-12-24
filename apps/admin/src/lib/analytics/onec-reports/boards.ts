/**
 * Доски отчётов 1С: названия и кнопки периода — без расчётов и запросов: их
 * рисуют и скелетоны (components/page-skeletons.tsx), которые грузятся с
 * первой страницей портала.
 */
export type OnecBoard = "revenue" | "sales" | "activities" | "funnel" | "zero" | "partner";

export const BOARD_NAMES: Record<OnecBoard, string> = {
  revenue: "Выручка",
  sales: "Продажи абонементов",
  activities: "Занятия",
  funnel: "Воронка пробных",
  zero: "Нулевая номенклатура",
  partner: "Мой город",
};

/**
 * Кнопки «С начала месяца / квартала / года»: их *-reference.js убирают их у
 * «Продаж», «Занятий», «Воронки» и «Моего города»; у «Выручки» и «Нулевой
 * номенклатуры» они остаются.
 */
export const ONEC_BOARD_PRESETS: Record<OnecBoard, boolean> = {
  revenue: true,
  zero: true,
  sales: false,
  activities: false,
  funnel: false,
  partner: false,
};
