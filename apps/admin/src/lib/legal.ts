/**
 * Открытые страницы портала без входа (решение владельца 2026-12-16):
 * «Политика конфиденциальности» `/privacy` и «О портале» `/about` — их
 * требует Google для публикации интеграции с Google Календарём
 * (GOOGLE_CALENDAR_SETUP.md), ссылки — под формой входа (`routes/auth.tsx`).
 *
 * Оператор — индивидуальный предприниматель, для которого сделан портал и
 * чьи серверы он использует. Сведения ИП — из открытого реестра (ЕГРИП),
 * их по закону показывают в политике; изменились — правка здесь и новая дата
 * `PRIVACY_UPDATED`.
 */
export const OPERATOR = {
  name: "Индивидуальный предприниматель Горобцов Дмитрий Андреевич",
  short: "ИП Горобцов Д. А.",
  inn: "440117833177",
  ogrnip: "314440112700015",
  address: "426000, Удмуртская Республика, г. Ижевск",
} as const;

/** Дата текущей редакции политики (показывается в её шапке). */
export const PRIVACY_UPDATED = "16 декабря 2026 г.";

export const PRIVACY_PATH = "/privacy";
export const ABOUT_PATH = "/about";

/** Политика Google для данных из его API — ссылка из раздела о Google. */
export const GOOGLE_USER_DATA_POLICY =
  "https://developers.google.com/terms/api-services-user-data-policy";
