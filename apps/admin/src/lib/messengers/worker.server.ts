/**
 * Чат-боты Telegram и MAX — фоновая работа сервера портала (под
 * `runsBackgroundWork()`, DEPLOY.md, шаг 19). Ботов сколько угодно; раз в
 * секунду, каждая очередь — своим циклом:
 * - события ботов (`messenger_inbox`): вход, сообщения в чаты
 *   (`inbound.server.ts`); события одного человека — по порядку, разных —
 *   параллельно; фото одного альбома — одним сообщением;
 * - сообщения чатов (`chat_bot_outbox`, `outbound.server.ts`) — так же;
 * - личные уведомления (`messenger_deliveries`, ставит `notif_send_ex`) —
 *   через бота с отметкой «Личные уведомления».
 * Приём: Telegram — опрос getUpdates (long polling) своим циклом у каждого
 * бота, аренда в базе — один сервер за раз; MAX — вебхук
 * `/api/messenger-bot/max`. Раз в час — уборка (`messenger_housekeeping`).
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
import { handleEvent, parseUpdate } from "./inbound.server";
import { type InEvent, notificationHtml, portalLink, telegramUpdateKey } from "./logic";
import { type OutItem, processItem } from "./outbound.server";
import type { Messenger } from "./types";

const TICK_MS = 1_000;
const BOTS_TTL_MS = 15_000;
const HOUSEKEEPING_MS = 60 * 60_000;
/** Сколько людей обслуживаем одновременно. */
const PARALLEL = 8;
/** Мессенджеры принимают ~30 сообщений в секунду на бота — шлём не чаще 25. */
const BOT_GAP_MS = 40;

type Queue = "inbox" | "chats" | "notifications";
const g = globalThis as typeof globalThis & {
  __chatBots?: {
    started: boolean;
    busy: Set<Queue>;
    bots: BotRow[];
    botsAt: number;
    loading: Promise<BotRow[]> | null;
    owner: string;
    polling: Set<string>;
    nextSend: Map<string, number>;
  };
};
const state = (g.__chatBots ??= {
  started: false,
  busy: new Set(),
  bots: [],
  botsAt: 0,
  loading: null,
  owner: randomUUID(),
  polling: new Set(),
  nextSend: new Map(),
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function bots(): Promise<BotRow[]> {
  if (Date.now() - state.botsAt <= BOTS_TTL_MS) return state.bots;
  state.loading ??= loadBots()
    .then((list) => {
      state.bots = list;
      state.botsAt = Date.now();
      return list;
    })
    .finally(() => {
      state.loading = null;
    });
  return state.loading;
}
const works = (b: BotRow | undefined): b is BotRow => !!b?.enabled && !!b.token_cipher;

/** Настройки ботов изменились (страница «Чат-боты»). */
export function resetMessengerBots() {
  state.botsAt = 0;
}

export function startMessengerBot() {
  if (state.started || !runsBackgroundWork() || !hasSupabaseAdmin()) return;
  if (!secretsReady()) return;
  state.started = true;
  setInterval(() => {
    void tick("inbox");
    void tick("chats");
    void tick("notifications");
    void startPollers();
  }, TICK_MS);
  setInterval(() => {
    void getSupabaseAdmin()
      .rpc("messenger_housekeeping")
      .then(({ error }) => error && console.error("[chat-bots] уборка", error.message));
  }, HOUSEKEEPING_MS);
}

const RUN: Record<Queue, (list: BotRow[]) => Promise<number>> = {
  inbox: runInbox,
  chats: runChats,
  notifications: runNotifications,
};

async function tick(queue: Queue) {
  if (state.busy.has(queue)) return;
  state.busy.add(queue);
  try {
    const list = await bots();
    if (!list.some(works)) return;
    while ((await RUN[queue](list)) > 0);
  } catch (e) {
    console.error(`[chat-bots] ${queue}`, (e as Error).message);
  } finally {
    state.busy.delete(queue);
  }
}

/** Группы — параллельно (до PARALLEL), внутри группы — по порядку. */
async function runGroups<T>(items: T[], key: (item: T) => string, run: (item: T) => Promise<void>) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    const list = groups.get(k);
    if (list) list.push(item);
    else groups.set(k, [item]);
  }
  const queue = [...groups.values()];
  await Promise.all(
    Array.from({ length: Math.min(PARALLEL, queue.length) }, async () => {
      for (let list = queue.shift(); list; list = queue.shift())
        for (const item of list) await run(item);
    }),
  );
}

/** Не чаще предела мессенджера на одного бота. */
async function pace(botId: string) {
  const at = Math.max(Date.now(), state.nextSend.get(botId) ?? 0);
  state.nextSend.set(botId, at + BOT_GAP_MS);
  if (at > Date.now()) await sleep(at - Date.now());
}

/** API ботов на один проход очереди (токен расшифровывается один раз). */
function apis(list: BotRow[]) {
  const cache = new Map<string, BotApi | null>();
  return (row: BotRow | undefined): BotApi | null => {
    if (!works(row)) return null;
    if (!cache.has(row.id)) cache.set(row.id, apiFromRow(row));
    return cache.get(row.id) ?? null;
  };
}

// ------------------------------------------------------------------ события ботов

type InboxRow = { id: number; bot_id: string; messenger: Messenger; payload: unknown };
type MessageEvent = Extract<InEvent, { type: "message" }>;
type Incoming = { ids: number[]; botId: string; ev: InEvent; album: MessageEvent[] };

async function runInbox(list: BotRow[]): Promise<number> {
  const admin = getSupabaseAdmin();
  const { data, error } = await admin.rpc("messenger_inbox_claim", { p_limit: 50 });
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as InboxRow[];
  const incoming: Incoming[] = [];
  const albums = new Map<string, Incoming>();
  for (const row of rows) {
    const ev = parseUpdate(row.messenger, row.payload);
    const key =
      ev.type === "message" && ev.album ? `${row.bot_id}:${ev.extUser}:${ev.album}` : null;
    const first = key ? albums.get(key) : undefined;
    if (first && ev.type === "message") {
      first.ids.push(row.id);
      first.album.push(ev);
      continue;
    }
    const item: Incoming = { ids: [row.id], botId: row.bot_id, ev, album: [] };
    incoming.push(item);
    if (key) albums.set(key, item);
  }
  const apiFor = apis(list);
  await runGroups(
    incoming,
    (i) => `${i.botId}:${"extUser" in i.ev ? i.ev.extUser : ""}`,
    async ({ ids, botId, ev, album }) => {
      let err: string | null = null;
      try {
        const row = list.find((b) => b.id === botId);
        const api = apiFor(row);
        if (api && row)
          await handleEvent(
            Object.assign(api, { botId, forNotifications: row.for_notifications }),
            ev,
            album,
          );
      } catch (e) {
        // Человек остановил бота — отвечать некому, повтор не поможет.
        if (!(e instanceof BotApiError && e.blocked)) err = (e as Error).message;
        if (err) console.error("[chat-bots] событие", botId, err);
      }
      for (const id of ids)
        await admin.rpc("messenger_inbox_finish", { p_id: id, p_ok: !err, p_error: err });
    },
  );
  return rows.length;
}

// ------------------------------------------------------------------ сообщения чатов

async function runChats(list: BotRow[]): Promise<number> {
  const { data, error } = await getSupabaseAdmin().rpc("chat_bot_claim", { p_limit: 60 });
  if (error) throw new Error(error.message);
  const items = (data ?? []) as OutItem[];
  const apiFor = apis(list);
  await runGroups(
    items,
    (i) => i.account.id,
    async (item) => {
      const botId = item.account.bot_id;
      const api = apiFor(list.find((b) => b.id === botId));
      if (api) await pace(botId);
      const problem = await processItem(api, item);
      if (problem) {
        console.error("[chat-bots] отправка", botId, problem);
        await markBot(botId, problem).catch(() => undefined);
      }
    },
  );
  return items.length;
}

// ------------------------------------------------------------------ личные уведомления

type DeliveryRow = {
  id: number;
  bot_id: string;
  messenger: Messenger;
  chat: string;
  kind: string;
  title: string;
  body: string | null;
  url: string | null;
  silent: boolean;
};

async function runNotifications(list: BotRow[]): Promise<number> {
  const { data, error } = await getSupabaseAdmin().rpc("messenger_claim", { p_limit: 50 });
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as DeliveryRow[];
  const apiFor = apis(list);
  await runGroups(
    rows,
    (r) => `${r.bot_id}:${r.chat}`,
    async (row) => {
      const api = apiFor(list.find((b) => b.id === row.bot_id));
      if (api) await pace(row.bot_id);
      await deliver(row, api);
    },
  );
  return rows.length;
}

async function deliver(row: DeliveryRow, api: BotApi | null) {
  const finish = (p: {
    ok: boolean;
    error?: string;
    blocked?: boolean;
    retryAfter?: number | null;
  }) =>
    getSupabaseAdmin().rpc("messenger_finish", {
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
    if (!err?.blocked) console.error("[chat-bots] уведомление", row.bot_id, message);
    await finish({
      ok: false,
      error: message,
      blocked: err?.blocked ?? false,
      retryAfter: err?.retryAfter ?? (err?.permanent ? 24 * 3600 : null),
    });
    if (err && !err.blocked && (err.status === 401 || err.status === 0))
      await markBot(row.bot_id, message).catch(() => undefined);
  }
}

// ------------------------------------------------------------------ опрос Telegram

/** Каждому включённому боту Telegram — свой цикл опроса. */
async function startPollers() {
  const list = await bots().catch(() => []);
  for (const b of list)
    if (b.messenger === "telegram" && works(b) && !state.polling.has(b.id)) void pollBot(b.id);
}

/** getUpdates по кругу, пока бот включён и аренда наша. */
async function pollBot(botId: string) {
  state.polling.add(botId);
  const admin = getSupabaseAdmin();
  try {
    for (;;) {
      try {
        const row = (await bots()).find((b) => b.id === botId);
        if (!works(row)) return;
        const { data: offset, error } = await admin.rpc("messenger_poll_lease", {
          p_bot: botId,
          p_owner: state.owner,
        });
        if (error) throw new Error(error.message);
        if (offset === null || offset === undefined) {
          await sleep(15_000);
          continue;
        }
        const updates = await telegramFromRow(row).getUpdates(Number(offset), 25);
        let next = Number(offset);
        for (const u of updates) {
          const key = telegramUpdateKey(u);
          if (key) {
            const { error: addErr } = await admin.rpc("messenger_inbox_add", {
              p_bot: botId,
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
          .eq("id", botId)
          .eq("token_cipher", row.token_cipher);
        if (updates.length) void tick("inbox");
      } catch (e) {
        const message = (e as Error).message;
        console.error("[chat-bots] telegram", botId, message);
        await markBot(botId, message).catch(() => undefined);
        await sleep(10_000);
      }
    }
  } finally {
    state.polling.delete(botId);
  }
}
