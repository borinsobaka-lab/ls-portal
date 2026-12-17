/**
 * Строки интерфейса клиентского приложения — только русский (решение
 * владельца 2026-12-17). Подробно — apps/client/CLAUDE.md, «Язык».
 *
 * - строки: const t = useT(); t("Записаться"); t.plural(n, "…|…|…");
 *   вне компонентов — currentT(); подписи в константах — msg("…") + t() при показе;
 * - даты и числа: t.date(d, {…}), t.time(d), t.number(n) (format.ts).
 */
export * from "./locales";
export { msg, currentT, getTranslator, useT, type Translator, type Vars } from "./translate";
