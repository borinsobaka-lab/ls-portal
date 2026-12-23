/**
 * Заявки клиентов из приложения (client_requests,
 * db/migrations/2026-10-15_zz_diagnostics_client_requests.sql): на
 * персональные занятия и на диагностику. «Обратная связь» → «Заявки».
 */

export type ClientRequestKind = "personal" | "diagnostic";

export const REQUEST_KIND_LABEL: Record<ClientRequestKind, string> = {
  personal: "Персональные занятия",
  diagnostic: "Диагностика",
};
