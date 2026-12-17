/**
 * Клиенты Bot API Telegram и MAX — отправка уведомлений и приём событий входа
 * (db/migrations/2026-12-17_zzzz_messenger_notifications.sql). Токены лежат в
 * `messenger_bots` шифртекстом (ключ ANALYTICS_SECRETS_KEY), расшифровывает
 * их только сервер.
 *
 * Telegram с сервера в России может быть недоступен: тогда запросы идут через
 * шлюз (`gateway_url`, Cloudflare Worker `deploy/telegram-bot-proxy/worker.js`,
 * секрет — заголовок `X-Gateway-Secret`). MAX — напрямую
 * (platform-api2.max.ru, токен — заголовок Authorization).
 */
import { decryptSecret } from "@/lib/analytics/server/secrets.server";
import { getSupabaseAdmin } from "@/integrations/supabase/client.server";
import type { Button, Messenger } from "./logic";

export class BotApiError extends Error {
  status: number;
  /** Человек остановил бота или удалил аккаунт. */
  blocked: boolean;
  /** Повторить не раньше (секунды). */
  retryAfter: number | null;
  /** Повтор не поможет. */
  permanent: boolean;
  constructor(
    message: string,
    o: { status?: number; blocked?: boolean; retryAfter?: number | null; permanent?: boolean } = {},
  ) {
    super(message);
    this.status = o.status ?? 0;
    this.blocked = o.blocked ?? false;
    this.retryAfter = o.retryAfter ?? null;
    this.permanent = o.permanent ?? false;
  }
}

export type SendOpts = { buttons?: Button[][]; silent?: boolean };

export interface BotApi {
  messenger: Messenger;
  me(): Promise<{ id: string; username: string; name: string }>;
  sendText(chat: string, html: string, opts?: SendOpts): Promise<string>;
  deleteMessage(chat: string, messageId: string): Promise<void>;
  answerCallback(callbackId: string, text?: string): Promise<void>;
}

const TIMEOUT_MS = 60_000;

// ------------------------------------------------------------------ Telegram

type TgResponse = {
  ok: boolean;
  result?: unknown;
  description?: string;
  error_code?: number;
  parameters?: { retry_after?: number };
};

function tgKeyboard(buttons?: Button[][]) {
  if (!buttons?.length) return undefined;
  return {
    inline_keyboard: buttons.map((row) =>
      row.map((b) =>
        b.url ? { text: b.text, url: b.url } : { text: b.text, callback_data: b.data ?? "-" },
      ),
    ),
  };
}

export function telegramApi(o: {
  token: string;
  gatewayUrl?: string | null;
  gatewaySecret?: string | null;
}) {
  const base = (o.gatewayUrl || "https://api.telegram.org").replace(/\/+$/, "");
  const headers: Record<string, string> = o.gatewaySecret
    ? { "X-Gateway-Secret": o.gatewaySecret }
    : {};

  async function call<T>(
    method: string,
    body: Record<string, unknown> | FormData,
    timeoutMs = TIMEOUT_MS,
  ): Promise<T> {
    const isForm = body instanceof FormData;
    let res: Response;
    try {
      res = await fetch(`${base}/bot${o.token}/${method}`, {
        method: "POST",
        headers: isForm ? headers : { ...headers, "Content-Type": "application/json" },
        body: isForm ? body : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      throw new BotApiError(`telegram ${method}: ${(e as Error).message}`);
    }
    let data: TgResponse;
    try {
      data = (await res.json()) as TgResponse;
    } catch {
      throw new BotApiError(`telegram ${method}: HTTP ${res.status}`, { status: res.status });
    }
    if (data.ok) return data.result as T;
    const code = data.error_code ?? res.status;
    const text = data.description ?? `HTTP ${res.status}`;
    throw new BotApiError(`telegram ${method}: ${text}`, {
      status: code,
      blocked: code === 403,
      retryAfter: data.parameters?.retry_after ?? null,
      permanent: code === 400 || code === 401 || code === 404,
    });
  }

  const msgId = (r: unknown) => String((r as { message_id?: number })?.message_id ?? "");

  const api: BotApi & {
    getUpdates(offset: number, timeoutSec: number): Promise<{ update_id: number }[]>;
    deleteWebhook(): Promise<void>;
    setCommands(): Promise<void>;
  } = {
    messenger: "telegram",
    async me() {
      const r = await call<{ id: number; username: string; first_name: string }>("getMe", {});
      return { id: String(r.id), username: r.username, name: r.first_name };
    },
    async sendText(chat, html, opts = {}) {
      const r = await call("sendMessage", {
        chat_id: chat,
        text: html,
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
        reply_markup: tgKeyboard(opts.buttons),
        ...(opts.silent ? { disable_notification: true } : {}),
      });
      return msgId(r);
    },
    async deleteMessage(chat, messageId) {
      await call("deleteMessage", { chat_id: chat, message_id: Number(messageId) });
    },
    async answerCallback(callbackId, text) {
      await call("answerCallbackQuery", {
        callback_query_id: callbackId,
        ...(text ? { text } : {}),
      });
    },
    async getUpdates(offset, timeoutSec) {
      return call<{ update_id: number }[]>(
        "getUpdates",
        {
          offset,
          timeout: timeoutSec,
          allowed_updates: ["message", "callback_query"],
        },
        (timeoutSec + 15) * 1000,
      );
    },
    async deleteWebhook() {
      await call("deleteWebhook", { drop_pending_updates: false });
    },
    async setCommands() {
      await call("setMyCommands", {
        commands: [
          { command: "help", description: "Что умеет бот" },
          { command: "logout", description: "Не присылать уведомления" },
        ],
      });
    },
  };
  return api;
}

// ------------------------------------------------------------------ MAX

export const MAX_API = "https://platform-api2.max.ru";

function maxKeyboard(buttons?: Button[][]) {
  if (!buttons?.length) return [];
  return [
    {
      type: "inline_keyboard",
      payload: {
        buttons: buttons.map((row) =>
          row.map((b) =>
            b.url
              ? { type: "link", text: b.text, url: b.url }
              : { type: "callback", text: b.text, payload: b.data ?? "-" },
          ),
        ),
      },
    },
  ];
}

export function maxApi(o: { token: string; baseUrl?: string | null }) {
  const base = (o.baseUrl || MAX_API).replace(/\/+$/, "");

  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${base}${path}`, {
        method,
        headers: {
          Authorization: o.token,
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (e) {
      throw new BotApiError(`max ${path}: ${(e as Error).message}`);
    }
    const text = await res.text();
    let data: Record<string, unknown> = {};
    try {
      data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      /* не JSON */
    }
    if (res.ok && data.success !== false) return data as T;
    const msg = String(data.message ?? data.code ?? text.slice(0, 200) ?? `HTTP ${res.status}`);
    throw new BotApiError(`max ${path}: ${msg}`, {
      status: res.status,
      blocked: res.status === 403 || /chat\.denied|blocked/i.test(msg),
      retryAfter: res.status === 429 ? 2 : null,
      permanent: res.status === 400 || res.status === 401 || res.status === 404,
    });
  }

  async function send(chat: string, body: Record<string, unknown>): Promise<string> {
    const r = await call<{ message?: { body?: { mid?: string } } }>(
      "POST",
      `/messages?chat_id=${encodeURIComponent(chat)}`,
      body,
    );
    return String(r.message?.body?.mid ?? "");
  }

  const api: BotApi & {
    subscribe(url: string, secret: string): Promise<void>;
    unsubscribe(url: string): Promise<void>;
    subscriptions(): Promise<string[]>;
  } = {
    messenger: "max",
    async me() {
      const r = await call<{
        user_id: number;
        username?: string;
        first_name?: string;
        name?: string;
      }>("GET", "/me");
      return {
        id: String(r.user_id),
        username: r.username ?? "",
        name: r.name ?? r.first_name ?? "",
      };
    },
    async sendText(chat, html, opts = {}) {
      return send(chat, {
        text: html,
        format: "html",
        attachments: maxKeyboard(opts.buttons),
        ...(opts.silent ? { notify: false } : {}),
      });
    },
    async deleteMessage(_chat, messageId) {
      await call("DELETE", `/messages?message_id=${encodeURIComponent(messageId)}`);
    },
    async answerCallback(callbackId, text) {
      await call(
        "POST",
        `/answers?callback_id=${encodeURIComponent(callbackId)}`,
        text ? { notification: text } : {},
      );
    },
    async subscribe(url, secret) {
      await call("POST", "/subscriptions", {
        url,
        secret,
        update_types: ["message_created", "bot_started", "message_callback"],
      });
    },
    async unsubscribe(url) {
      await call("DELETE", `/subscriptions?url=${encodeURIComponent(url)}`);
    },
    async subscriptions() {
      const r = await call<{ subscriptions?: { url: string }[] }>("GET", "/subscriptions");
      return (r.subscriptions ?? []).map((s) => s.url);
    },
  };
  return api;
}

// ------------------------------------------------------------------ боты из базы

export type BotRow = {
  messenger: Messenger;
  enabled: boolean;
  token_cipher: string | null;
  gateway_url: string | null;
  gateway_secret_cipher: string | null;
  bot_username: string | null;
  bot_name: string | null;
  poll_offset: number | null;
};

export async function loadBots(): Promise<BotRow[]> {
  const { data, error } = await getSupabaseAdmin()
    .from("messenger_bots")
    .select(
      "messenger, enabled, token_cipher, gateway_url, gateway_secret_cipher, bot_username, bot_name, poll_offset",
    );
  if (error) throw new Error(error.message);
  return (data ?? []) as BotRow[];
}

export function telegramFromRow(row: BotRow) {
  if (!row.token_cipher) throw new Error("messenger_no_token");
  return telegramApi({
    token: decryptSecret(row.token_cipher),
    gatewayUrl: row.gateway_url,
    gatewaySecret: row.gateway_secret_cipher ? decryptSecret(row.gateway_secret_cipher) : null,
  });
}

export function maxFromRow(row: BotRow) {
  if (!row.token_cipher) throw new Error("messenger_no_token");
  return maxApi({
    token: decryptSecret(row.token_cipher),
    baseUrl: process.env.MESSENGER_MAX_ORIGIN || null,
  });
}

export function apiFromRow(row: BotRow): BotApi {
  return row.messenger === "telegram" ? telegramFromRow(row) : maxFromRow(row);
}

/** Отметка «бот отвечает» или последняя ошибка — для страницы «Мессенджеры». */
export async function markBot(messenger: Messenger, error: string | null) {
  const now = new Date().toISOString();
  await getSupabaseAdmin()
    .from("messenger_bots")
    .update(
      error
        ? { last_error: error.slice(0, 500), last_error_at: now }
        : { last_ok_at: now, last_error: null },
    )
    .eq("messenger", messenger);
}
