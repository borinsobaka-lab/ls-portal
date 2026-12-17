/**
 * Бот уведомлений Telegram и MAX — фоновая работа сервера портала (под
 * `runsBackgroundWork()`, DEPLOY.md, шаг 19):
 * - отправка: очередь `messenger_deliveries` (ставит `notif_send_ex`) раз в
 *   2 с — текст уведомления и кнопка «Открыть в портале»; в «Не беспокоить»
 *   и тихие часы — без звука; бот остановлен — аккаунт помечается;
 * - вход: Telegram — опрос getUpdates (long polling, аренда в базе — один
 *   сервер за раз), MAX — вебхук `/api/messenger-bot/max`; события — в
 *   очередь `messenger_inbox`, разбирает `inbound.server.ts`;
 * - раз в час — уборка (`messenger_housekeeping`).
 * Ботов нет или они выключены — циклы почти ничего не делают (раз в 30 с
 * перечитывают настройки).
 */
import { randomUUID } from "node:crypto";

import { getSupabaseAdmin, hasSupabaseAdmin } from "@/integrations/supabase/client.server";
import { secretsReady } from "@/lib/analytics/server/secrets.server";
import { runsBackgroundWork } from "@/lib/worker-kicks.server";
import {
  type BotApi,
  BotApiError,
  type BotRow,
  apiFromRow,
  loadBots,
  markBot,
  telegramFromRow,
} from "./api.server";
import { handleUpdate } from "./inbound.server";
import { type Messenger, notificationHtml, portalLink, telegramUpdateKey } from "./logic";

const TICK_MS = 2_000;
const BOTS_TTL_MS = 30_000;
const HOUSEKEEPING_MS = 60 * 60_000;
/** Telegram — не больше ~30 сообщений в секунду на бота: шлём по 5 сразу. */
const PARALLEL = 5;

const g = globalThis as typeof globalThis & {
  __messengerBot?: {
    started: boolean;
    running: boolean;
    bots: BotRow[];
    botsAt: number;
    owner: string;
    polling: boolean;
  };
};
const state = (g.__messengerBot ??= {
  started: false,
  running: false,
  bots: [],
  botsAt: 0,
  owner: randomUUID(),
  polling: false,
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function bots(force = false): Promise<BotRow[]> {
  if (force || Date.now() - state.botsAt > BOTS_TTL_MS) {
    state.bots = await loadBots();
    state.botsAt = Date.now();
  }
  return state.bots;
}

/** Настройки ботов изменились (страница «Мессенджеры»). */
export function resetMessengerBots() {
  state.botsAt = 0;
}

export function startMessengerBot() {
  if (state.started || !runsBackgroundWork() || !hasSupabaseAdmin()) return;
  if (!secretsReady()) return;
  state.started = true;
  setInterval(() => void tick(), TICK_MS);
  setInterval(() => {
    void getSupabaseAdmin()
      .rpc("messenger_housekeeping")
      .then(({ error }) => error && console.error("[messenger-bot] уборка", error.message));
  }, HOUSEKEEPING_MS);
  void pollTelegram();
}

async function tick() {
  if (state.running) return;
  state.running = true;
  try {
    const list = await bots();
    if (!list.some((b) => b.enabled && b.token_cipher)) return;
    // Сначала вход (ответы на кнопки быстрее), потом уведомления.
    for (let i = 0; i < 5 && (await runInbox(list)) > 0; i++);
    for (let i = 0; i < 5 && (await runDeliveries(list)) > 0; i++);
  } catch (e) {
    console.error("[messenger-bot]", (e as Error).message);
  } finally {
    state.running = false;
  }
}

type InboxRow = { id: number; messenger: Messenger; payload: unknown; attempts: number };

async function runInbox(list: BotRow[]): Promise<number> {
  const admin = getSupabaseAdmin();
  const { data, error } = await admin.rpc("messenger_inbox_claim", { p_limit: 20 });
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as InboxRow[];
  for (const row of rows) {
    const bot = list.find((b) => b.messenger === row.messenger && b.enabled && b.token_cipher);
    let ok = true;
    let err: string | null = null;
    if (bot) {
      try {
        await handleUpdate(apiFromRow(bot), row.payload);
      } catch (e) {
        ok = false;
        err = (e as Error).message;
        console.error("[messenger-bot] событие", row.messenger, err);
      }
    }
    await admin.rpc("messenger_inbox_finish", { p_id: row.id, p_ok: ok, p_error: err });
  }
  return rows.length;
}

type DeliveryRow = {
  id: number;
  messenger: Messenger;
  chat: string;
  kind: string;
  title: string;
  body: string | null;
  url: string | null;
  silent: boolean;
  attempts: number;
};

async function runDeliveries(list: BotRow[]): Promise<number> {
  const admin = getSupabaseAdmin();
  const { data, error } = await admin.rpc("messenger_claim", { p_limit: 50 });
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as DeliveryRow[];
  const apis = new Map<Messenger, BotApi | null>();
  const apiFor = (m: Messenger) => {
    if (!apis.has(m)) {
      const bot = list.find((b) => b.messenger === m && b.enabled && b.token_cipher);
      apis.set(m, bot ? apiFromRow(bot) : null);
    }
    return apis.get(m) ?? null;
  };
  for (let i = 0; i < rows.length; i += PARALLEL) {
    await Promise.all(
      rows.slice(i, i + PARALLEL).map((row) => deliver(row, apiFor(row.messenger))),
    );
  }
  return rows.length;
}

async function deliver(row: DeliveryRow, api: BotApi | null) {
  const admin = getSupabaseAdmin();
  const finish = (p: {
    ok: boolean;
    error?: string | null;
    blocked?: boolean;
    retryAfter?: number | null;
  }) =>
    admin.rpc("messenger_finish", {
      p_id: row.id,
      p_ok: p.ok,
      p_error: p.error ?? null,
      p_blocked: p.blocked ?? false,
      p_retry_after: p.retryAfter ?? null,
    });
  if (!api) {
    await finish({ ok: false, error: "Бот выключен", retryAfter: 600 });
    return;
  }
  const link = portalLink(process.env.ADMIN_APP_URL, row.url);
  try {
    await api.sendText(row.chat, notificationHtml(row, row.messenger), {
      silent: row.silent,
      buttons: link ? [[{ text: "Открыть в портале", url: link }]] : undefined,
    });
    await finish({ ok: true });
  } catch (e) {
    const err = e instanceof BotApiError ? e : null;
    const message = (e as Error).message;
    if (!err?.blocked) console.error("[messenger-bot] отправка", row.messenger, message);
    await finish({
      ok: false,
      error: message,
      blocked: err?.blocked ?? false,
      retryAfter: err?.retryAfter ?? (err?.permanent ? 24 * 3600 : null),
    });
    if (err && !err.blocked && (err.status === 401 || err.status === 0))
      await markBot(row.messenger, message).catch(() => undefined);
  }
}

/** Telegram: getUpdates по кругу, пока бот включён и аренда наша. */
async function pollTelegram() {
  if (state.polling) return;
  state.polling = true;
  const admin = getSupabaseAdmin();
  for (;;) {
    try {
      const { data: offset, error } = await admin.rpc("messenger_poll_lease", {
        p_messenger: "telegram",
        p_owner: state.owner,
      });
      if (error) throw new Error(error.message);
      if (offset === null || offset === undefined) {
        await sleep(15_000);
        continue;
      }
      const bot = (await bots()).find((b) => b.messenger === "telegram");
      if (!bot?.token_cipher) {
        await sleep(15_000);
        continue;
      }
      const api = telegramFromRow(bot);
      const updates = await api.getUpdates(Number(offset), 25);
      let next = Number(offset);
      for (const u of updates) {
        const key = telegramUpdateKey(u);
        if (key) {
          const { error: addErr } = await admin.rpc("messenger_inbox_add", {
            p_messenger: "telegram",
            p_key: key,
            p_payload: u,
          });
          if (addErr) throw new Error(addErr.message);
        }
        next = Math.max(next, u.update_id + 1);
      }
      await admin
        .from("messenger_bots")
        .update({ poll_offset: next, last_ok_at: new Date().toISOString(), last_error: null })
        .eq("messenger", "telegram");
      if (updates.length) void tick();
    } catch (e) {
      const message = (e as Error).message;
      console.error("[messenger-bot] telegram", message);
      await markBot("telegram", message).catch(() => undefined);
      await sleep(10_000);
    }
  }
}
