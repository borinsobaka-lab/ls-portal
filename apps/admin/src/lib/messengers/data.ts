/**
 * Уведомления в Telegram и MAX — запросы браузера
 * (db/migrations/2026-12-17_zzzz_messenger_notifications.sql).
 * Ключи — `["messengers", …]`.
 */
import { queryOptions } from "@tanstack/react-query";

import { supabase } from "@/integrations/supabase/client";
import { unwrap } from "@/lib/query";
import type { Messenger } from "./logic";

export type MessengerStatus = {
  bots: { messenger: Messenger; username: string; name: string | null }[];
  accounts: {
    messenger: Messenger;
    username: string | null;
    display_name: string | null;
    linked_at: string;
    blocked: boolean;
  }[];
};

export type MessengerAdminBot = {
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

export type MessengerAdminAccount = {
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

export type MessengerAdminOverview = {
  bots: MessengerAdminBot[];
  accounts: MessengerAdminAccount[];
  sent_7d: number;
  pending: number;
  failed_7d: number;
};

export const messengerStatusQuery = queryOptions({
  queryKey: ["messengers", "status"],
  queryFn: () => unwrap<MessengerStatus>(supabase.rpc("messenger_status")),
  staleTime: 60_000,
  meta: { errorMessage: "Не удалось загрузить мессенджеры" },
});

export const messengerAdminQuery = queryOptions({
  queryKey: ["messengers", "admin"],
  queryFn: () => unwrap<MessengerAdminOverview>(supabase.rpc("messenger_admin_overview")),
  meta: { errorMessage: "Не удалось загрузить мессенджеры" },
});

export async function messengerLinkStart(messenger: Messenger) {
  return unwrap<{ token: string; username: string }>(
    supabase.rpc("messenger_link_start", { p_messenger: messenger }),
  );
}

export async function messengerUnlink(messenger: Messenger) {
  await unwrap(supabase.rpc("messenger_unlink", { p_messenger: messenger }));
}

export async function messengerTest() {
  return unwrap<number>(supabase.rpc("messenger_test"));
}

export async function messengerAdminUnlink(accountId: string) {
  await unwrap(supabase.rpc("messenger_admin_unlink", { p_account: accountId }));
}

export function messengerErrorText(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  if (msg.includes("messenger_off")) return "Бот этого мессенджера не настроен";
  if (msg.includes("messenger_not_linked")) return "Сначала подключите мессенджер";
  if (msg.includes("notif_test_rate_limit")) return "Проверочное — не чаще раза в минуту";
  if (msg.includes("messenger_no_token")) return "Сначала укажите токен бота";
  if (msg.includes("messenger_server_not_ready"))
    return "На сервере не заданы ANALYTICS_SECRETS_KEY или APP_SUPABASE_SERVICE_KEY";
  if (msg.includes("messenger_check_failed"))
    return `Бот не ответил: ${msg.split("messenger_check_failed:")[1]?.trim() ?? ""}`;
  if (msg.includes("forbidden")) return "Нет прав";
  return msg;
}
