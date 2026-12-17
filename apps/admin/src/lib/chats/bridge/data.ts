/**
 * Чаты ↔ Telegram и MAX — запросы браузера (db/migrations/2026-12-17_zzz_chat_bridge.sql).
 * Ключи — `["chat-bridge", …]`.
 */
import { queryOptions, useQuery } from "@tanstack/react-query";

import { supabase } from "@/integrations/supabase/client";
import { unwrap } from "@/lib/query";
import type { ChatRow } from "@/lib/chats/types";
import type { Messenger } from "./logic";

export type BridgeStatus = {
  bots: { messenger: Messenger; username: string; name: string | null }[];
  accounts: {
    messenger: Messenger;
    username: string | null;
    display_name: string | null;
    linked_at: string;
    blocked: boolean;
  }[];
};

export type BridgeAdminBot = {
  messenger: Messenger;
  enabled: boolean;
  has_token: boolean;
  gateway_url: string | null;
  has_gateway_secret: boolean;
  username: string | null;
  name: string | null;
  last_ok_at: string | null;
  last_error: string | null;
  last_error_at: string | null;
  updated_at: string;
};

export type BridgeAdminAccount = {
  id: string;
  messenger: Messenger;
  user_id: string;
  name: string;
  username: string | null;
  display_name: string | null;
  linked_via: "link" | "email" | "login";
  linked_at: string;
  last_seen_at: string | null;
  blocked: boolean;
};

export type BridgeAdminOverview = {
  bots: BridgeAdminBot[];
  accounts: BridgeAdminAccount[];
  chats: number;
  outbox_pending: number;
  outbox_failed: number;
  inbox_failed: number;
};

export const bridgeStatusQuery = queryOptions({
  queryKey: ["chat-bridge", "status"],
  queryFn: () => unwrap<BridgeStatus>(supabase.rpc("chat_bridge_status")),
  staleTime: 60_000,
  meta: { errorMessage: "Не удалось загрузить мессенджеры" },
});

export const bridgeAdminQuery = queryOptions({
  queryKey: ["chat-bridge", "admin"],
  queryFn: () => unwrap<BridgeAdminOverview>(supabase.rpc("chat_bridge_admin_overview")),
  meta: { errorMessage: "Не удалось загрузить мессенджеры" },
});

export const bridgeMembersQuery = (chatId: string) =>
  queryOptions({
    queryKey: ["chat-bridge", "members", chatId],
    queryFn: async () =>
      (await unwrap<{ user_id: string; messenger: Messenger }[] | null>(
        supabase.rpc("chat_bridge_members", { p_chat: chatId }),
      )) ?? [],
    staleTime: 60_000,
  });

export async function bridgeLinkStart(messenger: Messenger) {
  return unwrap<{ token: string; username: string }>(
    supabase.rpc("chat_bridge_link_start", { p_messenger: messenger }),
  );
}

export async function bridgeUnlink(messenger: Messenger) {
  await unwrap(supabase.rpc("chat_bridge_unlink", { p_messenger: messenger }));
}

export async function bridgeAdminUnlink(accountId: string) {
  await unwrap(supabase.rpc("chat_bridge_admin_unlink", { p_account: accountId }));
}

export async function bridgeSet(chatId: string, on: boolean) {
  await unwrap(supabase.rpc("chat_bridge_set", { p_chat: chatId, p_on: on }));
}

export function bridgeErrorText(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  if (msg.includes("chat_bridge_off")) return "Бот этого мессенджера не настроен";
  if (msg.includes("chat_admin_only")) return "Это могут только владелец и админы группы";
  if (msg.includes("chat_bridge_no_token")) return "Сначала укажите токен бота";
  if (msg.includes("chat_bridge_server_not_ready"))
    return "На сервере не заданы ANALYTICS_SECRETS_KEY или APP_SUPABASE_SERVICE_KEY";
  if (msg.includes("chat_bridge_check_failed"))
    return `Бот не ответил: ${msg.split("chat_bridge_check_failed:")[1]?.trim() ?? ""}`;
  if (msg.includes("forbidden")) return "Нет прав";
  return msg;
}

/** Кто из участников вошёл в бота: userId → мессенджеры. */
export function useBridgeMembers(chat: ChatRow | null) {
  const on = !!chat?.settings?.bridge;
  const q = useQuery({ ...bridgeMembersQuery(chat?.id ?? ""), enabled: on && !!chat });
  const map = new Map<string, Messenger[]>();
  for (const r of q.data ?? []) map.set(r.user_id, [...(map.get(r.user_id) ?? []), r.messenger]);
  return map;
}
