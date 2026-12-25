/**
 * «ИИ-агенты» — запросы браузера (db/migrations/2026-12-25_zzzzzz_mcp.sql).
 * Ключи — `["mcp", …]`. Сами подключения и журнал закрыты браузеру — только RPC.
 */
import { type QueryClient, queryOptions } from "@tanstack/react-query";

import { supabase } from "@/integrations/supabase/client";
import { unwrap } from "@/lib/query";

import type { McpSection } from "./sections";

export type AgentConnection = {
  id: string;
  /** oauth — подключён из приложения (Claude, ChatGPT…), key — ключ доступа. */
  kind: "oauth" | "key";
  name: string;
  /** Куда клиент возвращал человека при подключении (его домен). */
  redirect_host: string | null;
  sections: McpSection[];
  can_write: boolean;
  /** «Инструменты по запросу»: агент получает поиск по каталогу, а не весь список. */
  compact: boolean;
  created_at: string;
  last_used_at: string | null;
  calls_count: number;
  expires_at: string | null;
  active: boolean;
};

export type AgentCall = {
  id: number;
  connection_id: string;
  connection_name: string;
  tool: string;
  ok: boolean;
  error: string | null;
  ms: number | null;
  /** Над чем был вызов: id и короткие параметры (текстов нет). */
  subject: string | null;
  created_at: string;
};

export type AdminAgentConnection = AgentConnection & {
  user_id: string;
  user_name: string;
  avatar_url: string | null;
  revoked_at: string | null;
  calls_7d: number;
};

/** Можно ли человеку подключать агентов (пункт меню и кнопка в «Моём аккаунте»). */
export const mcpStatusQuery = queryOptions({
  queryKey: ["mcp", "status"],
  queryFn: () => unwrap<{ allowed: boolean; connections: number }>(supabase.rpc("mcp_status")),
  staleTime: 10 * 60_000,
  meta: { errorMessage: "Не удалось проверить доступ к ИИ-агентам" },
});

export const agentConnectionsQuery = queryOptions({
  queryKey: ["mcp", "connections"],
  queryFn: () => unwrap<AgentConnection[]>(supabase.rpc("mcp_connections_list")),
  meta: { errorMessage: "Не удалось загрузить подключения ИИ-агентов" },
});

export const CALLS_PAGE = 50;

export async function loadAgentCalls(
  connection: string | null,
  before: number | null,
): Promise<AgentCall[]> {
  return unwrap<AgentCall[]>(
    supabase.rpc("mcp_calls_list", {
      p_connection: connection,
      p_before: before,
      p_limit: CALLS_PAGE,
    }),
  );
}

export async function updateAgentConnection(
  id: string,
  patch: { sections?: McpSection[]; can_write?: boolean; compact?: boolean; name?: string },
): Promise<AgentConnection> {
  return unwrap<AgentConnection>(supabase.rpc("mcp_connection_update", { p_id: id, p: patch }));
}

export async function revokeAgentConnection(id: string): Promise<void> {
  await unwrap(supabase.rpc("mcp_connection_revoke", { p_id: id }));
}

export const adminAgentsQuery = queryOptions({
  queryKey: ["mcp", "admin"],
  queryFn: () =>
    unwrap<{ connections: AdminAgentConnection[]; calls_7d: number; errors_7d: number }>(
      supabase.rpc("mcp_admin_overview"),
    ),
  meta: { errorMessage: "Не удалось загрузить подключения ИИ-агентов" },
});

export async function adminRevokeAgentConnection(id: string): Promise<void> {
  await unwrap(supabase.rpc("mcp_admin_revoke", { p_id: id }));
}

export const invalidateAgents = (qc: QueryClient) => qc.invalidateQueries({ queryKey: ["mcp"] });
