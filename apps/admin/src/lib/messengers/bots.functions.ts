import { createHash, randomBytes } from "node:crypto";

import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { getSupabaseAdmin, hasSupabaseAdmin } from "@/integrations/supabase/client.server";
import { encryptSecret, secretsReady } from "@/lib/analytics/server/secrets.server";
import { type BotRow, apiFromRow, loadBots, maxFromRow, telegramFromRow } from "./api.server";
import { resetMessengerBots } from "./worker.server";

/**
 * «Управление» → «Портал» → «Чат-боты» (право «Управляет чат-ботами»):
 * токены шифрует сервер (ANALYTICS_SECRETS_KEY), проверяет бота (getMe /
 * GET /me) и включает приём: Telegram — опрос getUpdates (вебхук снимается),
 * MAX — подписка вебхука на `<ADMIN_APP_URL>/api/messenger-bot/max` со своим
 * случайным секретом у каждого бота (в базе — только его SHA-256). Права
 * проверяет база от имени человека (`messenger_bots_overview`).
 */

export type BotsServerConfig = { ready: boolean; problems: string[] };

const webhookUrl = () => {
  const base = (process.env.ADMIN_APP_URL ?? "").replace(/\/+$/, "");
  return base.startsWith("https://") ? `${base}/api/messenger-bot/max` : null;
};

async function requireManager(supabase: {
  rpc: (fn: string) => PromiseLike<{ error: { message: string } | null }>;
}) {
  const { error } = await supabase.rpc("messenger_bots_overview");
  if (error) throw new Error("forbidden");
}
function requireServer() {
  if (!hasSupabaseAdmin() || !secretsReady()) throw new Error("messenger_server_not_ready");
}

/** Начать приём: команды и опрос Telegram, подписка вебхука MAX. */
async function connect(row: BotRow): Promise<Record<string, unknown>> {
  if (row.messenger === "telegram") {
    const api = telegramFromRow(row);
    await api.deleteWebhook();
    await api.setCommands();
    return {};
  }
  const url = webhookUrl();
  if (!url) throw new Error("ADMIN_APP_URL не задан или не https");
  const api = maxFromRow(row);
  const secret = randomBytes(24).toString("hex");
  // Прежняя подписка на этот адрес заменяется новой (с новым секретом).
  await api.unsubscribe(url).catch(() => undefined);
  await api.subscribe(url, secret);
  return { webhook_secret_hash: createHash("sha256").update(secret).digest("hex") };
}

/** Перестать принимать события (MAX — снять вебхук; Telegram опрашивает портал). */
async function disconnect(row: BotRow) {
  const url = webhookUrl();
  if (row.messenger === "max" && url && row.token_cipher)
    await maxFromRow(row)
      .unsubscribe(url)
      .catch(() => undefined);
}

export const getBotsConfig = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<BotsServerConfig> => {
    await requireManager(context.supabase);
    const problems: string[] = [];
    if (!hasSupabaseAdmin()) problems.push("Не задан APP_SUPABASE_SERVICE_KEY.");
    if (!secretsReady())
      problems.push("Не задан ANALYTICS_SECRETS_KEY — токены ботов не зашифровать.");
    if (!webhookUrl())
      problems.push(
        "ADMIN_APP_URL не задан или не https — боты MAX не смогут принимать сообщения.",
      );
    return { ready: problems.length === 0, problems };
  });

const saveInput = z
  .object({
    /** Нет — новый бот. */
    id: z.string().uuid().nullable(),
    messenger: z.enum(["telegram", "max"]),
    title: z.string().trim().min(1).max(100),
    token: z.string().trim().max(500).optional(),
    enabled: z.boolean(),
    forNotifications: z.boolean(),
    gatewayUrl: z
      .string()
      .trim()
      .max(300)
      .refine((v) => v === "" || /^https:\/\/\S+$/.test(v), "Адрес шлюза — https://…")
      .optional(),
    gatewaySecret: z.string().trim().max(300).optional(),
  })
  .strict();

export const saveBot = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) => saveInput.parse(data))
  .handler(async ({ context, data }): Promise<{ id: string; username: string | null }> => {
    await requireManager(context.supabase);
    requireServer();
    const admin = getSupabaseAdmin();
    const all = await loadBots();
    const current = data.id ? all.find((b) => b.id === data.id) : undefined;
    if (data.id && current?.messenger !== data.messenger) throw new Error("messenger_off");

    // Новому боту Telegram — шлюз уже работающего: адрес на сервере один.
    const gateway = current ?? all.find((b) => b.messenger === "telegram" && b.gateway_url) ?? null;
    const row: BotRow = {
      id: current?.id ?? "",
      messenger: data.messenger,
      title: data.title,
      enabled: data.enabled,
      for_notifications: data.forNotifications,
      token_cipher: data.token ? encryptSecret(data.token) : (current?.token_cipher ?? null),
      gateway_url: null,
      gateway_secret_cipher: null,
      bot_username: null,
      bot_name: null,
      poll_offset: null,
    };
    if (data.gatewayUrl !== undefined || data.gatewaySecret) {
      // Через шлюз проходят токены — его адрес меняет только суперадминистратор.
      const { data: ok } = await admin.rpc("access_has_right", {
        _user_id: context.userId,
        _right: "portal.admin",
      });
      if (ok !== true) throw new Error("forbidden");
    }
    if (data.messenger === "telegram") {
      row.gateway_url =
        data.gatewayUrl === undefined ? (gateway?.gateway_url ?? null) : data.gatewayUrl || null;
      row.gateway_secret_cipher = data.gatewaySecret
        ? encryptSecret(data.gatewaySecret)
        : row.gateway_url
          ? (gateway?.gateway_secret_cipher ?? null)
          : null;
    }
    if (!row.token_cipher) throw new Error("messenger_no_token");

    const now = new Date().toISOString();
    const patch: Record<string, unknown> = {
      messenger: row.messenger,
      title: row.title,
      enabled: row.enabled,
      token_cipher: row.token_cipher,
      gateway_url: row.gateway_url,
      gateway_secret_cipher: row.gateway_secret_cipher,
      updated_at: now,
      updated_by: context.userId,
      ...(data.token ? { poll_offset: null } : {}),
    };
    // Выключить бота можно и тогда, когда мессенджер не отвечает.
    if (row.enabled || data.token) {
      let me: { id: string; username: string; name: string };
      try {
        me = await apiFromRow(row).me();
      } catch (e) {
        throw new Error(`messenger_check_failed: ${(e as Error).message}`);
      }
      if (!me.username) throw new Error("messenger_no_username");
      const { data: known } = await admin
        .from("messenger_bots")
        .select("id, external_id")
        .eq("messenger", row.messenger);
      const rows = (known ?? []) as { id: string; external_id: string | null }[];
      if (rows.some((b) => b.external_id === me.id && b.id !== current?.id))
        throw new Error("messenger_bot_exists");
      // Вошедшие и чаты принадлежат прежнему боту — подменить его нельзя.
      const own = rows.find((b) => b.id === current?.id)?.external_id;
      if (own && own !== me.id) throw new Error("messenger_other_bot");
      Object.assign(patch, {
        external_id: me.id,
        bot_username: me.username,
        bot_name: me.name,
        last_ok_at: now,
        last_error: null,
      });
      if (row.enabled) {
        try {
          Object.assign(patch, await connect(row));
        } catch (e) {
          throw new Error(`messenger_check_failed: ${(e as Error).message}`);
        }
      }
    }
    if (!row.enabled && current?.enabled) await disconnect(current);

    // Бот личных уведомлений — один на мессенджер: прежний снимается.
    if (data.forNotifications) {
      const { error } = await admin
        .from("messenger_bots")
        .update({ for_notifications: false })
        .eq("messenger", row.messenger)
        .eq("for_notifications", true)
        .neq("id", current?.id ?? "00000000-0000-0000-0000-000000000000");
      if (error) throw new Error(error.message);
    }
    patch.for_notifications = data.forNotifications;
    const { data: saved, error } = current
      ? await admin
          .from("messenger_bots")
          .update(patch)
          .eq("id", current.id)
          .select("id, bot_username")
          .single()
      : await admin
          .from("messenger_bots")
          .insert({ ...patch, created_by: context.userId })
          .select("id, bot_username")
          .single();
    if (error)
      throw new Error(
        error.message.includes("messenger_bots_external_uidx")
          ? "messenger_bot_exists"
          : error.message,
      );
    resetMessengerBots();
    const s = saved as { id: string; bot_username: string | null };
    return { id: s.id, username: s.bot_username };
  });

const idInput = (data: unknown) => z.object({ id: z.string().uuid() }).strict().parse(data);

/** Удалить бота: его чаты остаются без бота, вошедшие — выходят. */
export const deleteBot = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(idInput)
  .handler(async ({ context, data }): Promise<void> => {
    await requireManager(context.supabase);
    requireServer();
    const row = (await loadBots()).find((b) => b.id === data.id);
    if (!row) return;
    if (row.enabled) await disconnect(row);
    const { error } = await getSupabaseAdmin().from("messenger_bots").delete().eq("id", row.id);
    if (error) throw new Error(error.message);
    resetMessengerBots();
  });

/** «Проверить»: бот отвечает? У включённого заодно обновляется приём событий. */
export const checkBot = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(idInput)
  .handler(async ({ context, data }): Promise<{ ok: boolean; error: string | null }> => {
    await requireManager(context.supabase);
    requireServer();
    const row = (await loadBots()).find((b) => b.id === data.id);
    if (!row?.token_cipher) return { ok: false, error: "messenger_no_token" };
    const now = new Date().toISOString();
    let patch: Record<string, unknown>;
    let problem: string | null = null;
    try {
      const me = await apiFromRow(row).me();
      patch = {
        bot_username: me.username,
        bot_name: me.name,
        ...(row.enabled ? await connect(row) : {}),
        last_ok_at: now,
        last_error: null,
      };
    } catch (e) {
      problem = (e as Error).message;
      patch = { last_error: problem.slice(0, 500), last_error_at: now };
    }
    const { error } = await getSupabaseAdmin()
      .from("messenger_bots")
      .update(patch)
      .eq("id", row.id);
    if (error) throw new Error(error.message);
    resetMessengerBots();
    return { ok: !problem, error: problem && `messenger_check_failed: ${problem}` };
  });
