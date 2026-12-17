/** Способ оплаты продаж (sales.payment_method, other_sales.payment_method). */
export type PaymentMethod = "cash" | "card" | "transfer" | "app";

export const PAYMENT_METHOD_LABEL: Record<PaymentMethod, string> = {
  cash: "Наличные",
  card: "Карта",
  transfer: "Перевод",
  app: "Приложение",
};

export const PAYMENT_METHODS = Object.keys(PAYMENT_METHOD_LABEL) as PaymentMethod[];

/** Откуда продажа: из админки (портал) или из клиентского приложения. */
export type SaleSource = "admin" | "mobile";

export function saleSourceLabel(source: string | null | undefined) {
  return source === "mobile" ? "Приложение" : "Портал";
}

/**
 * Номенклатура клуба (memberships.kind): пакет тренировок, пакет
 * персональных тренировок, разовое посещение или пробное посещение. Пакет
 * тренировок, разовое и пробное расходуются на групповых занятиях
 * (visits_left), пакет персональных — на персональных (personal_left; туда
 * же — подарочные персональные пакета тренировок, memberships.personal_count).
 *
 * Абонемент переноса (carryover, 2026-11-10) — для клиентов купленной
 * студии: у номенклатуры только название, остаток и срок у каждого свои —
 * задаются при выдаче (продажа «Перенос», sales.carryover_*;
 * db/migrations/2026-12-17_zzzzz_club_14_packages_carryover_membership.sql).
 */
export type MembershipKind = "package" | "personal" | "single" | "trial" | "carryover";

export const MEMBERSHIP_KIND_LABEL: Record<MembershipKind, string> = {
  package: "Пакет тренировок",
  personal: "Пакет персональных тренировок",
  single: "Разовое посещение",
  trial: "Пробное посещение",
  carryover: "Абонемент переноса",
};
export const MEMBERSHIP_KINDS: MembershipKind[] = [
  "package",
  "personal",
  "single",
  "trial",
  "carryover",
];

/**
 * Разовое посещение (memberships.kind = single, 2026-10-15): условия
 * постоянные — их же проверяет база (memberships_single_terms_check,
 * db/migrations/2026-10-15_zz_packages_single_visit.sql). Стоимость задают в
 * «Номенклатурах». Продаёт только администратор: в приложении разового нет.
 */
export const SINGLE_VISIT = {
  name: "Разовое посещение",
  visits: 1,
  durationDays: 30,
  payments: 1,
} as const;

/**
 * Тип продажи (sales.sale_kind) — для аналитики: сколько продали сразу в
 * клубе, сколько допродали потом (например, в чате), сколько продлили. null —
 * продажа без типа (старые продажи, приложение).
 * «Перенос» — выдача абонемента переноса клиенту купленной студии: не
 * продажа, в дашборде продажей не считается.
 */
export type SaleKind = "new" | "trial" | "upsell" | "renewal" | "carryover";

export const SALE_KIND_LABEL: Record<SaleKind, string> = {
  new: "Новая продажа",
  trial: "Оплата пробного",
  upsell: "Допродажа",
  renewal: "Продление",
  carryover: "Перенос",
};
export const SALE_KINDS: SaleKind[] = ["new", "trial", "upsell", "renewal", "carryover"];

/** Цвет типа продажи — кружок в колонке «Тип продажи» и плашка иконки в выборе типа. */
export const SALE_KIND_DOT: Record<SaleKind, string> = {
  new: "bg-emerald-500",
  trial: "bg-emerald-500",
  upsell: "bg-blue-500",
  renewal: "bg-violet-500",
  carryover: "bg-amber-500",
};

/** Короткое пояснение на плитке выбора типа продажи. */
export const SALE_KIND_DESCRIPTION: Record<SaleKind, string> = {
  new: "Продажа пакета в клубе",
  trial: "Пробное посещение из «Номенклатур»",
  upsell: "Продали позже — например, в чате",
  renewal: "Новый пакет клиенту, у которого уже были абонементы",
  carryover: "Клиент купленной студии: её остаток и срок",
};

/** Пояснение под заголовком диалога продажи — по типу. */
export const SALE_KIND_HINT: Record<SaleKind, string> = {
  new: "Продажа в клубе. Выберите клиента и пакет — стоимость подтянется автоматически.",
  trial: "Продажа пробного посещения. Пробное из «Номенклатур» подставится само.",
  upsell:
    "Продажа позже первого визита — например, в чате. Заполняется как обычная продажа, в отчётах учитывается отдельно.",
  renewal:
    "Новый пакет клиенту, у которого уже были абонементы. Заполняется как обычная продажа, в отчётах учитывается отдельно.",
  carryover:
    "Абонемент переноса для клиента купленной студии: остаток тренировок и срок — как были у неё. Это не продажа: в выручку идут только доплаты долга.",
};

/**
 * Подтверждение удаления продажи абонемента («Абонементы»):
 * продажа и выданный по ней абонемент клиента удаляются вместе
 * (db/migrations/2026-10-11_zzzzzz_sale_membership_delete.sql).
 */
export function saleDeleteDescription(clientName: string | null, membershipName: string | null) {
  const what = [clientName, membershipName && `«${membershipName}»`].filter(Boolean).join(", ");
  return (
    (what ? `${what}. ` : "") +
    "Продажа и выданный по ней абонемент удалятся вместе: абонемент пропадёт у клиента в приложении, " +
    "удалятся и платежи рассрочки, и возвраты по продаже. Отмеченные посещения останутся. " +
    "Если продажа заменила прежний абонемент клиента и его срок не вышел, прежний снова станет действующим."
  );
}

/**
 * «Добавлен» в «Абонементах» — client_packages_list.added_via
 * (db/migrations/2026-10-18_zzz_client_packages_added_via.sql).
 */
export type SaleAddedVia = "admin" | "import" | "mobile";

export const SALE_ADDED_VIA_LABEL: Record<SaleAddedVia, string> = {
  admin: "Админка",
  import: "Из 1С",
  mobile: "Приложение",
};

/** Подсказки «?»: у полей формы продажи и у колонок «Абонементов». */
export const SALE_TIPS = {
  soldAt: "С этой даты начинается абонемент: от неё считается срок действия и график рассрочки.",
  membership:
    "Тарифы из «Номенклатур». Если у клиента уже есть действующий или замороженный абонемент, новый его заменит. Пакет персональных заменяет только пакет персональных, пакет тренировок — только пакет тренировок.",
  promo: "Только пометка для учёта — скидку сам не считает. Уменьшите «Стоимость» вручную.",
  amount:
    "Подставляется цена тарифа. Уменьшите её, чтобы дать скидку, — разница сохранится как скидка.",
  paymentsCount:
    "Сколькими платежами клиент оплатит пакет. Максимум задан в «Номенклатурах». Платежи — раз в месяц от даты продажи.",
  firstPayment:
    "Сколько клиент внёс на месте в клубе. Остаток делится поровну на следующие платежи.",
  trainer:
    "Тренер, который был с клиентом, когда тот купил абонемент (например, вёл пробное). За продажу ему начисляется бонус к зарплате. Не было — оставьте «Без тренера».",
  saleKind:
    "Новая продажа — в клубе, пробное — пробное посещение, допродажа — продали позже (например, в чате), продление — клиенту, у которого уже были абонементы, перенос — клиенту купленной студии.",
};

// Календарная арифметика по Y-M-D: без Date-парсинга (он читает дату как UTC)
// и с прижатием к концу месяца — 31 января + 1 мес. = 28/29 февраля, а не 3 марта.
export function addMonthsISO(iso: string, months: number) {
  const [y, m, d] = iso.split("-").map(Number);
  const total = y * 12 + (m - 1) + months;
  const ny = Math.floor(total / 12);
  const nm = total % 12;
  const lastDay = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  const nd = Math.min(d, lastDay);
  return `${ny}-${String(nm + 1).padStart(2, "0")}-${String(nd).padStart(2, "0")}`;
}

/**
 * Сколько не хватает графику платежей до стоимости продажи («Редактировать
 * платежи» в «Абонементах»): 0 — график покрывает стоимость. Считается в
 * тетри (копейках), чтобы 33,33 + 33,33 + 33,34 давали ровно 100.
 */
export function scheduleShortfall(total: number, amounts: number[]): number {
  const cents = (v: number) => Math.round((Number.isFinite(v) ? v : 0) * 100);
  const missing = cents(total) - amounts.reduce((sum, a) => sum + cents(a), 0);
  return Math.max(0, missing) / 100;
}
