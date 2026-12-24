/**
 * FitBase: допустимые значения параметров адреса отчётов. Отдельно от
 * расчётов (reports.ts, trials.ts, rules.ts): проверка адреса маршрута
 * (`validateSearch`) грузится с первой страницей портала, расчёты — только
 * со своей (CLAUDE.md, «Быстродействие»).
 */
export const FB_BRANDS = ["Lady Stretch", "Lady Jump"] as const;

/** Статусы записи в «Проверке записей». */
export const FB_REVIEW_STATUSES: Record<string, string> = {
  registered: "Не подтверждено",
  confirmed: "Подтверждено",
  visited: "Пришёл",
  no_show: "Не пришёл",
  late_cancel: "Поздняя отмена",
  refused: "Отказался",
  waiting: "Лист ожидания",
  pending_payment: "Ожидание оплаты",
  unknown: "Статус не сопоставлен",
};
