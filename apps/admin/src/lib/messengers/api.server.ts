/**
 * Клиенты Bot API Telegram и MAX — общий вид для отправки и приёма
 * (db/migrations/2026-12-25_chat_bots.sql). Ботов сколько угодно, токены
 * лежат в `messenger_bots` шифртекстом (ключ ANALYTICS_SECRETS_KEY),
 * расшифровывает их только сервер.
 *
 * Telegram с сервера в России может быть недоступен: тогда запросы идут через
 * шлюз (`gateway_url`, Cloudflare Worker `deploy/telegram-bot-proxy/worker.js`,
 * секрет — заголовок `X-Gateway-Secret`). MAX — напрямую
 * (platform-api2.max.ru, токен — заголовок Authorization).
 */
import { decryptSecret } from "@/lib/analytics/server/secrets.server";
import { getSupabaseAdmin } from "@/integrations/supabase/client.server";
import type { Button, SendKind } from "./logic";
import type { Messenger } from "./types";
import { TELEGRAM_DOWNLOAD_LIMIT } from "./logic";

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

export type OutFile = { data: Uint8Array; name: string; mime: string; duration?: number };
export type SendOpts = { buttons?: Button[][]; replyTo?: string | null; silent?: boolean };
/** Уже загруженный в мессенджер файл — чтобы не слать его байты каждому. */
export type FileHandle = { kind: SendKind; ref: unknown };

export interface BotApi {
  messenger: Messenger;
  me(): Promise<{ id: string; username: string; name: string }>;
  sendText(chat: string, html: string, opts?: SendOpts): Promise<string>;
  sendFile(
    chat: string,
    kind: SendKind,
    file: OutFile | FileHandle,
    captionHtml: string,
    opts?: SendOpts,
  ): Promise<{ id: string; handle: FileHandle | null }>;
  editText(chat: string, messageId: string, html: string, buttons?: Button[][]): Promise<void>;
  editCaption(chat: string, messageId: string, html: string): Promise<void>;
  /** Только кнопки (опрос после голоса). */
  editButtons(chat: string, messageId: string, buttons: Button[][]): Promise<void>;
  deleteMessage(chat: string, messageId: string): Promise<void>;
  answerCallback(callbackId: string, text?: string): Promise<void>;
  /** Файл человека: file_id Telegram или адрес MAX. */
  download(ref: string, maxBytes: number): Promise<Uint8Array>;
}

const TIMEOUT_MS = 60_000;

async function readLimited(res: Response, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(res.headers.get("content-length") ?? 0);
  if (declared > maxBytes) throw new BotApiError("file_too_big", { permanent: true });
  const reader = res.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > maxBytes) {
      await reader.cancel();
      throw new BotApiError("file_too_big", { permanent: true });
    }
    chunks.push(value);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

const blob = (f: OutFile) =>
  new Blob([new Uint8Array(f.data)], { type: f.mime || "application/octet-stream" });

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

function telegramApi(o: {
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
        ...(opts.replyTo
          ? {
              reply_parameters: {
                message_id: Number(opts.replyTo),
                allow_sending_without_reply: true,
              },
            }
          : {}),
      });
      return msgId(r);
    },
    async sendFile(chat, kind, file, captionHtml, opts = {}) {
      const sent = "ref" in file ? file.kind : kind;
      const method = `send${sent[0].toUpperCase()}${sent.slice(1)}`;
      const form = new FormData();
      form.set("chat_id", chat);
      if ("ref" in file) form.set(sent, String(file.ref));
      else {
        form.set(sent, blob(file), file.name);
        if (file.duration && (sent === "voice" || sent === "audio" || sent === "video"))
          form.set("duration", String(Math.round(file.duration)));
      }
      if (captionHtml) {
        form.set("caption", captionHtml);
        form.set("parse_mode", "HTML");
      }
      if (opts.silent) form.set("disable_notification", "true");
      const kb = tgKeyboard(opts.buttons);
      if (kb) form.set("reply_markup", JSON.stringify(kb));
      if (opts.replyTo)
        form.set(
          "reply_parameters",
          JSON.stringify({ message_id: Number(opts.replyTo), allow_sending_without_reply: true }),
        );
      try {
        const r = await call<Record<string, unknown>>(method, form, 180_000);
        const media = Array.isArray(r[sent]) ? (r[sent] as unknown[]).at(-1) : r[sent];
        const ref = (media as { file_id?: string } | undefined)?.file_id;
        return { id: msgId(r), handle: ref ? { kind: sent, ref } : null };
      } catch (e) {
        // Картинку или голосовое Telegram не принял (размеры, формат) — файлом.
        if (!("ref" in file) && sent !== "document" && e instanceof BotApiError && e.status === 400)
          return api.sendFile(chat, "document", file, captionHtml, opts);
        throw e;
      }
    },
    async editText(chat, messageId, html, buttons) {
      try {
        await call("editMessageText", {
          chat_id: chat,
          message_id: Number(messageId),
          text: html,
          parse_mode: "HTML",
          link_preview_options: { is_disabled: true },
          reply_markup: tgKeyboard(buttons),
        });
      } catch (e) {
        if (!(e instanceof BotApiError && /not modified/i.test(e.message))) throw e;
      }
    },
    async editCaption(chat, messageId, html) {
      try {
        await call("editMessageCaption", {
          chat_id: chat,
          message_id: Number(messageId),
          caption: html,
          parse_mode: "HTML",
        });
      } catch (e) {
        if (!(e instanceof BotApiError && /not modified/i.test(e.message))) throw e;
      }
    },
    async editButtons(chat, messageId, buttons) {
      try {
        await call("editMessageReplyMarkup", {
          chat_id: chat,
          message_id: Number(messageId),
          reply_markup: tgKeyboard(buttons) ?? { inline_keyboard: [] },
        });
      } catch (e) {
        if (!(e instanceof BotApiError && /not modified/i.test(e.message))) throw e;
      }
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
    async download(ref, maxBytes) {
      const limit = Math.min(maxBytes, TELEGRAM_DOWNLOAD_LIMIT);
      const f = await call<{ file_path?: string; file_size?: number }>("getFile", { file_id: ref });
      if (!f.file_path || (f.file_size ?? 0) > limit)
        throw new BotApiError("file_too_big", { permanent: true });
      const res = await fetch(`${base}/file/bot${o.token}/${f.file_path}`, {
        headers,
        signal: AbortSignal.timeout(180_000),
      });
      if (!res.ok)
        throw new BotApiError(`telegram file: HTTP ${res.status}`, { status: res.status });
      return readLimited(res, limit);
    },
    async getUpdates(offset, timeoutSec) {
      return call<{ update_id: number }[]>(
        "getUpdates",
        {
          offset,
          timeout: timeoutSec,
          allowed_updates: ["message", "edited_message", "callback_query"],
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
          { command: "help", description: "Как пользоваться ботом" },
          { command: "chats", description: "Мои чаты в этом боте" },
          { command: "logout", description: "Выйти — ничего не присылать" },
        ],
      });
    },
  };
  return api;
}

// ------------------------------------------------------------------ MAX

const MAX_API = "https://platform-api2.max.ru";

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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function maxApi(o: { token: string; baseUrl?: string | null }) {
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

  async function upload(
    kind: SendKind,
    file: OutFile,
  ): Promise<{ type: string; payload: unknown }> {
    const type =
      kind === "photo"
        ? "image"
        : kind === "video"
          ? "video"
          : kind === "voice" || kind === "audio"
            ? "audio"
            : "file";
    const slot = await call<{ url?: string; token?: string }>("POST", `/uploads?type=${type}`);
    if (!slot.url) throw new BotApiError("max upload: нет адреса загрузки");
    const form = new FormData();
    form.set("data", blob(file), file.name);
    let res: Response;
    try {
      res = await fetch(slot.url, {
        method: "POST",
        headers: { Authorization: o.token },
        body: form,
        signal: AbortSignal.timeout(300_000),
      });
    } catch (e) {
      throw new BotApiError(`max upload: ${(e as Error).message}`);
    }
    const raw = await res.text();
    if (!res.ok)
      throw new BotApiError(`max upload: HTTP ${res.status} ${raw.slice(0, 200)}`, {
        status: res.status,
      });
    let up: Record<string, unknown> = {};
    try {
      up = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    } catch {
      /* видео и аудио отвечают не JSON — токен из первого шага */
    }
    if (type === "image" && up.photos) return { type, payload: { photos: up.photos } };
    const token = (up.token as string | undefined) ?? slot.token;
    if (!token) throw new BotApiError("max upload: нет токена файла");
    return { type, payload: { token } };
  }

  async function send(chat: string, body: Record<string, unknown>): Promise<string> {
    // Файл после загрузки обрабатывается не сразу — attachment.not.ready.
    for (let i = 0; ; i++) {
      try {
        const r = await call<{ message?: { body?: { mid?: string } } }>(
          "POST",
          `/messages?chat_id=${encodeURIComponent(chat)}`,
          body,
        );
        return String(r.message?.body?.mid ?? "");
      } catch (e) {
        if (i < 6 && e instanceof BotApiError && /not\.ready|not ready/i.test(e.message)) {
          await sleep(1000 * 2 ** i);
          continue;
        }
        throw e;
      }
    }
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
        ...(opts.replyTo ? { link: { type: "reply", mid: opts.replyTo } } : {}),
      });
    },
    async sendFile(chat, kind, file, captionHtml, opts = {}) {
      const att = "ref" in file ? file.ref : await upload(kind, file);
      const id = await send(chat, {
        text: captionHtml || undefined,
        format: "html",
        attachments: [att, ...maxKeyboard(opts.buttons)],
        ...(opts.silent ? { notify: false } : {}),
        ...(opts.replyTo ? { link: { type: "reply", mid: opts.replyTo } } : {}),
      });
      return { id, handle: { kind, ref: att } };
    },
    async editText(_chat, messageId, html, buttons) {
      await call("PUT", `/messages?message_id=${encodeURIComponent(messageId)}`, {
        text: html,
        format: "html",
        ...(buttons ? { attachments: maxKeyboard(buttons) } : {}),
      });
    },
    async editCaption(_chat, messageId, html) {
      // Без attachments MAX оставляет вложения как есть.
      await call("PUT", `/messages?message_id=${encodeURIComponent(messageId)}`, {
        text: html,
        format: "html",
      });
    },
    async editButtons(_chat, messageId, buttons) {
      await call("PUT", `/messages?message_id=${encodeURIComponent(messageId)}`, {
        attachments: maxKeyboard(buttons),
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
    async download(ref, maxBytes) {
      if (!/^https:\/\//.test(ref))
        throw new BotApiError("max file: неверный адрес", { permanent: true });
      const res = await fetch(ref, { signal: AbortSignal.timeout(180_000) });
      if (!res.ok) throw new BotApiError(`max file: HTTP ${res.status}`, { status: res.status });
      return readLimited(res, maxBytes);
    },
    async subscribe(url, secret) {
      await call("POST", "/subscriptions", {
        url,
        secret,
        update_types: [
          "message_created",
          "message_edited",
          "message_removed",
          "bot_started",
          "message_callback",
        ],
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
  id: string;
  messenger: Messenger;
  title: string | null;
  enabled: boolean;
  for_notifications: boolean;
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
      "id, messenger, title, enabled, for_notifications, token_cipher, gateway_url, gateway_secret_cipher, bot_username, bot_name, poll_offset",
    );
  if (error) throw new Error(error.message);
  return (data ?? []) as BotRow[];
}

type BotAccess = Pick<
  BotRow,
  "messenger" | "token_cipher" | "gateway_url" | "gateway_secret_cipher"
>;

export function telegramFromRow(row: BotAccess) {
  if (!row.token_cipher) throw new Error("messenger_no_token");
  return telegramApi({
    token: decryptSecret(row.token_cipher),
    gatewayUrl: row.gateway_url,
    gatewaySecret: row.gateway_secret_cipher ? decryptSecret(row.gateway_secret_cipher) : null,
  });
}

export function maxFromRow(row: BotAccess) {
  if (!row.token_cipher) throw new Error("messenger_no_token");
  return maxApi({
    token: decryptSecret(row.token_cipher),
    baseUrl: process.env.MESSENGER_MAX_ORIGIN || null,
  });
}

export function apiFromRow(row: BotAccess): BotApi {
  return row.messenger === "telegram" ? telegramFromRow(row) : maxFromRow(row);
}

/** Отметка «бот отвечает» или последняя ошибка — для страницы «Чат-боты». */
export async function markBot(botId: string, error: string | null) {
  const now = new Date().toISOString();
  await getSupabaseAdmin()
    .from("messenger_bots")
    .update(
      error
        ? { last_error: error.slice(0, 500), last_error_at: now }
        : { last_ok_at: now, last_error: null },
    )
    .eq("id", botId);
}
