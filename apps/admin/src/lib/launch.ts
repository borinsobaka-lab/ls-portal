/**
 * Разделы клубов на портале LadyFitPro.
 *
 * Первый этап (решения владельца 2026-10-27): база знаний, «Академия»,
 * «Аналитика». 2026-12-17 из портала Base40 перенесён функционал клуба и
 * клиентского приложения — база для российских клубов (решение владельца).
 * Пока он в разработке: «Клуб» (расписание, клиенты, абонементы, сотрудники,
 * «Рабочий день»), «Мобильное приложение», «Управление» → «Клубы» и
 * «Экспорт», шапка клуба (поиск клиента, «Рабочий день», выбор клуба) —
 * только тем, у кого право «Тестовые разделы» → «Клуб и приложение»
 * (`preview.club`, суперадминистратору — само; фокус-группе его ставит
 * владелец в «Ролях»). Данные клуба при этом, как всегда, — по ролям в
 * клубах (RLS).
 *
 * «Дашборд» и «Скрипты LS» не перенесены под Россию — скрыты всем, как и
 * «Импорт из 1С» (импорт клиентов и абонементов будет свой).
 *
 * Только интерфейс: таблицы, RLS и права в базе этим не меняются.
 */
import type { AdminAccess } from "@/lib/admin-access";
import type { RailSectionKey } from "@/lib/nav-sections";

/** Право тестового доступа к разделам клуба и приложения. */
export const CLUBS_PREVIEW_RIGHT = "preview.club" as const;

/** Открыты ли человеку разделы клубов (в разработке — по праву). */
export function clubsOpen(access: AdminAccess | null | undefined): boolean {
  return !!access?.rights.includes(CLUBS_PREVIEW_RIGHT);
}

/** Разделы рейки, которых нет на портале: их страницы закрыты всем. */
export const HIDDEN_RAIL_SECTIONS: ReadonlySet<RailSectionKey> = new Set<RailSectionKey>([
  "dashboard",
  "scripts",
]);

/** Пункты «Управления», которых нет: перенос клиентов из 1С. */
export const HIDDEN_MANAGE_URLS: ReadonlySet<string> = new Set(["/import-1c"]);

/** Пункты «Управления» разделов клубов — по праву `preview.club`. */
export const CLUB_MANAGE_URLS: ReadonlySet<string> = new Set(["/studios", "/export"]);

/**
 * Права скрытых разделов (каталог access_permissions): в ролях их не видно —
 * «Скрипты LS» и раздел клуба «Дашборд».
 */
const HIDDEN_PERMISSIONS = new Set(["scripts", "club.dashboard"]);

export function isHiddenPermission(key: string): boolean {
  return HIDDEN_PERMISSIONS.has(key);
}
