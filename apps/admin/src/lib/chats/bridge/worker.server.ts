/**
 * Чаты ↔ Telegram и MAX — фоновая работа сервера портала (под
 * `runsBackgroundWork()`, DEPLOY.md, шаг 19):
 * - Telegram — опрос getUpdates (long polling, аренда в базе — один сервер
 *   за раз), события — в очередь `chat_bridge_inbox`;
 * - MAX — события приходят вебхуком (`/api/chat-bridge/max`) в ту же очередь;
 * - раз в 2 с — разбор входящих и отправка исходящих (`chat_bridge_outbox`);
 * - раз в час — уборка (`chat_bridge_housekeeping`).
 * Ботов нет или они выключены — циклы почти ничего не делают (раз в 30 с
 * перечитывают настройки).
 */
import { randomUUID } from "node:crypto";

import { getSupabaseAdmin, hasSupabaseAdmin } from "@/integrations/supabase/client.server";
import { secretsReady } from "@/lib/analytics/server/secrets.server";
import { runsBackgroundWork } from "@/lib/worker-kicks.server";
import { type BotRow, apiFromRow, loadBots, markBot, telegramFromRow } from "./api.server";
import { handleUpdate } from "./inbound.server";
import { runOutbox } from "./outbound.server";
import type { Messenger } from "./logic";
import { telegramUpdateKey } from "./logic";

const TICK_MS = 2_000;
const BOTS_TTL_MS = 30_000;
const HOUSEKEEPING_MS = 60 * 60_000;

const g = globalThis as typeof globalThis & {
  __chatBridge?: {
    started: boolean;
    running: boolean;
    bots: BotRow[];
    botsAt: number;
    owner: string;
    polling: boolean;
  };
};
const state = (g.__chatBridge ??= {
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
export function resetBridgeBots() {
  state.botsAt = 0;
}

export function startChatBridge() {
  if (state.started || !runsBackgroundWork() || !hasSupabaseAdmin()) return;
  if (!secretsReady()) return;
  state.started = true;
  setInterval(() => void tick(), TICK_MS);
  setInterval(() => {
    void getSupabaseAdmin()
      .rpc("chat_bridge_housekeeping")
      .then(({ error }) => error && console.error("[chat-bridge] уборка", error.message));
  }, HOUSEKEEPING_MS);
  void pollTelegram();
}

async function tick() {
  if (state.running) return;
  state.running = true;
  try {
    const list = await bots();
    if (!list.some((b) => b.enabled && b.token_cipher)) return;
    // Сначала входящие (ответы на кнопки быстрее), потом исходящие.
    for (let i = 0; i < 5 && (await runInbox(list)) > 0; i++);
    for (let i = 0; i < 5 && (await runOutbox(list)) > 0; i++);
  } catch (e) {
    console.error("[chat-bridge]", (e as Error).message);
  } finally {
    state.running = false;
  }
}

type InboxRow = { id: number; messenger: Messenger; payload: unknown; attempts: number };

export async function runInbox(list: BotRow[]): Promise<number> {
  const admin = getSupabaseAdmin();
  const { data, error } = await admin.rpc("chat_bridge_inbox_claim", { p_limit: 20 });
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
        console.error("[chat-bridge] событие", row.messenger, err);
      }
    }
    await admin.rpc("chat_bridge_inbox_finish", { p_id: row.id, p_ok: ok, p_error: err });
  }
  return rows.length;
}

/** Telegram: getUpdates по кругу, пока бот включён и аренда наша. */
async function pollTelegram() {
  if (state.polling) return;
  state.polling = true;
  const admin = getSupabaseAdmin();
  for (;;) {
    try {
      const { data: offset, error } = await admin.rpc("chat_bridge_poll_lease", {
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
          const { error: addErr } = await admin.rpc("chat_bridge_inbox_add", {
            p_messenger: "telegram",
            p_key: key,
            p_payload: u,
          });
          if (addErr) throw new Error(addErr.message);
        }
        next = Math.max(next, u.update_id + 1);
      }
      await admin
        .from("chat_bridge_bots")
        .update({ poll_offset: next, last_ok_at: new Date().toISOString(), last_error: null })
        .eq("messenger", "telegram");
      if (updates.length) void tick();
    } catch (e) {
      const message = (e as Error).message;
      console.error("[chat-bridge] telegram", message);
      await markBot("telegram", message).catch(() => undefined);
      await sleep(10_000);
    }
  }
}
