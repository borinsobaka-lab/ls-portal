/**
 * «Маркетинг Lady Stretch / Lady Jump»: параметры адреса — отдельно от
 * расчётов страницы (marketing.ts), их берёт `validateSearch` маршрута.
 */
export type MktResult = "first" | "today";

/** Адрес отчёта: месяц, город, партнёр, режим результата (их параметры формы). */
export type MktSearch = {
  month?: string;
  city?: string;
  partner?: string;
  result?: MktResult;
};

export function validateMktSearch(s: Record<string, unknown>): MktSearch {
  const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
  return {
    month: typeof s.month === "string" && /^\d{4}-\d{2}$/.test(s.month) ? s.month : undefined,
    city: str(s.city),
    partner: str(s.partner),
    result: s.result === "first" ? "first" : undefined,
  };
}
