/**
 * Чат-боты Telegram и MAX — запросы браузера
 * (db/migrations/2026-12-25_chat_bots.sql). Ключи — `["messengers", …]`.
 */
import { type QueryClient, queryOptions } from "@tanstack/react-query";

import { supabase } from "@/integrations/supabase/client";
import { unwrap } from "@/lib/query";
import type { Messenger } from "./types";

/** Вошёл в бота, не вошёл, остановил бота. */
export type BotState = "on" | "none" | "blocked";

export type MessengerStatus = {
  bots: { bot_id: string; messenger: Messenger; username: string; name: string | null }[];
  accounts: {
    bot_id: string;
    messenger: Messenger;
    username: string | null;
    display_name: string | null;
    linked_at: string;
    blocked: boolean;
  }[];
  /** Боты групп и каналов, где человек участник. */
  chat_bots: {
    bot_id: string;
    messenger: Messenger;
    username: string;
    name: string | null;
    chats: string[];
    state: BotState;
  }[];
};

export type BotRecord = {
  id: string;
  messenger: Messenger;
  title: string;
  enabled: boolean;
  for_notifications: boolean;
  has_token: boolean;
  gateway_url: string | null;
  has_gateway_secret: boolean;
  username: string | null;
  name: string | null;
  last_ok_at: string | null;
  last_error: string | null;
  last_error_at: string | null;
  created_at: string;
  chats: number;
  accounts: number;
};
export type BotsOverview = { bots: BotRecord[]; pending: number; failed_7d: number };

export type BotDetails = {
  chats: { chat_id: string; title: string; channel: boolean; members: number; linked: number }[];
  people: {
    account_id: string | null;
    user_id: string;
    name: string;
    username: string | null;
    display_name: string | null;
    linked_via: "link" | "email" | "login" | null;
    linked_at: string | null;
    last_seen_at: string | null;
    state: BotState | "no_access";
  }[];
};

export type ChatBots = {
  bots: {
    bot_id: string;
    messenger: Messenger;
    title: string;
    username: string | null;
    enabled: boolean;
    my_state: BotState;
  }[];
  /** Из чего выбрать — только владельцу и админам чата. */
  options:
    | {
        bot_id: string;
        messenger: Messenger;
        title: string;
        username: string;
        other_chats: number;
      }[]
    | null;
};
/** Вошедшие в бота участники чата; остальных в ответе нет. `off` — у чата «Уведомления: нет». */
export type ChatBotMember = {
  user_id: string;
  messenger: Messenger;
  state: "on" | "blocked" | "off";
  account_id: string | null;
};

export const messengerStatusQuery = queryOptions({
  queryKey: ["messengers", "status"],
  queryFn: () => unwrap<MessengerStatus>(supabase.rpc("messenger_status")),
  staleTime: 60_000,
  meta: { errorMessage: "Не удалось загрузить мессенджеры" },
});

export const botsOverviewQuery = queryOptions({
  queryKey: ["messengers", "overview"],
  queryFn: () => unwrap<BotsOverview>(supabase.rpc("messenger_bots_overview")),
  meta: { errorMessage: "Не удалось загрузить чат-ботов" },
});

export const botDetailsQuery = (botId: string) =>
  queryOptions({
    queryKey: ["messengers", "bot", botId],
    queryFn: () => unwrap<BotDetails>(supabase.rpc("messenger_bot_details", { p_bot: botId })),
    meta: { errorMessage: "Не удалось загрузить бота" },
  });

export const chatBotsQuery = (chatId: string) =>
  queryOptions({
    queryKey: ["messengers", "chat", chatId],
    queryFn: () => unwrap<ChatBots>(supabase.rpc("chat_bots_get", { p_chat: chatId })),
    staleTime: 30_000,
    meta: { errorMessage: "Не удалось загрузить чат-ботов" },
  });

export const chatBotMembersQuery = (chatId: string) =>
  queryOptions({
    queryKey: ["messengers", "chat-members", chatId],
    queryFn: () => unwrap<ChatBotMember[]>(supabase.rpc("chat_bot_members", { p_chat: chatId })),
    staleTime: 30_000,
    meta: { errorMessage: "Не удалось загрузить, кто вошёл в бота" },
  });

export const invalidateBots = (qc: QueryClient) =>
  qc.invalidateQueries({ queryKey: ["messengers"] });

export async function setChatBot(chatId: string, messenger: Messenger, botId: string | null) {
  await unwrap(
    supabase.rpc("chat_bot_set", { p_chat: chatId, p_messenger: messenger, p_bot: botId }),
  );
}
export async function unlinkChatMember(chatId: string, accountId: string) {
  await unwrap(supabase.rpc("chat_bot_unlink", { p_chat: chatId, p_account: accountId }));
}

export async function messengerLinkStart(botId: string) {
  return unwrap<{ token: string; username: string; messenger: Messenger }>(
    supabase.rpc("messenger_link_start", { p_bot: botId }),
  );
}
export async function messengerUnlink(botId: string) {
  await unwrap(supabase.rpc("messenger_unlink", { p_bot: botId }));
}
export async function messengerTest() {
  return unwrap<number>(supabase.rpc("messenger_test"));
}
export async function unlinkBotAccount(accountId: string) {
  await unwrap(supabase.rpc("messenger_bot_unlink", { p_account: accountId }));
}

export function messengerErrorText(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  if (msg.includes("messenger_off")) return "Этот бот выключен или больше не доступен";
  if (msg.includes("messenger_not_linked")) return "Сначала подключите мессенджер";
  if (msg.includes("notif_test_rate_limit")) return "Проверочное — не чаще раза в минуту";
  if (msg.includes("messenger_no_token")) return "Сначала укажите токен бота";
  if (msg.includes("messenger_bot_exists")) return "Этот бот уже добавлен";
  if (msg.includes("messenger_other_bot"))
    return "Это токен другого бота. Чтобы сменить бота, добавьте нового, а этого удалите";
  if (msg.includes("messenger_no_username"))
    return "У бота нет имени (@username) — задайте его в мессенджере";
  if (msg.includes("messenger_server_not_ready"))
    return "На сервере не заданы ANALYTICS_SECRETS_KEY или APP_SUPABASE_SERVICE_KEY";
  if (msg.includes("messenger_check_failed")) {
    const why = msg.split("messenger_check_failed:")[1]?.trim() ?? "";
    return /unauthorized|401|invalid.*token|access_token/i.test(why)
      ? "Токен не подошёл — проверьте, что он скопирован целиком"
      : `Бот не ответил: ${why}`;
  }
  if (msg.includes("chat_admin_only")) return "Бота выбирают владелец и администраторы чата";
  if (msg.includes("forbidden")) return "Нет прав";
  return msg;
}
