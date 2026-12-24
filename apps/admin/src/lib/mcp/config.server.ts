import { hasSupabaseAdmin } from "@/integrations/supabase/client.server";

/**
 * MCP портала (MCP.md): сотрудник подключает ИИ-агента, агент работает от его
 * имени. Сервер MCP — сам портал, адрес — `<портал>/api/mcp`.
 *
 * Переменные (Coolify, runtime): `ADMIN_APP_URL` — адрес портала (он же
 * issuer OAuth и основа адреса сервера MCP), `SUPABASE_JWT_SECRET` — секрет
 * подписи токенов Supabase (`JWT_SECRET` сервиса Supabase): им сервер
 * выпускает короткий токен на сотрудника, чтобы ходить в базу от его имени.
 * Без секрета MCP выключен: адрес отвечает 503, страница «ИИ-агенты» — «не
 * настроено».
 */
export const MCP_PATH = "/api/mcp";
/** Сроки (секунды): access-токен, refresh-токен (от последнего обновления), токен базы на вызов. */
export const ACCESS_TOKEN_SECONDS = 60 * 60;
export const REFRESH_TOKEN_SECONDS = 90 * 24 * 60 * 60;
export const USER_JWT_SECONDS = 120;
/** Вызовов инструментов в минуту на подключение. */
export const CALLS_PER_MINUTE = 120;

/** Адрес портала без «/» в конце: из `ADMIN_APP_URL`, без неё — из запроса (разработка). */
export function mcpOrigin(request?: Request): string {
  const configured = (process.env.ADMIN_APP_URL ?? "").trim().replace(/\/+$/, "");
  if (configured) return configured;
  return request ? new URL(request.url).origin : "";
}

/** Адрес сервера MCP — он же `resource` в OAuth (RFC 8707). */
export function mcpResource(origin: string): string {
  return origin + MCP_PATH;
}

export function mcpJwtSecret(): string {
  return (process.env.SUPABASE_JWT_SECRET ?? "").trim();
}

export function mcpEnabled(): boolean {
  return !!mcpJwtSecret() && hasSupabaseAdmin();
}
