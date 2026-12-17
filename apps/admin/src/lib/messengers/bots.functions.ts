import { randomBytes, createHash } from "node:crypto";

import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { getSupabaseAdmin, hasSupabaseAdmin } from "@/integrations/supabase/client.server";
import { encryptSecret, secretsReady } from "@/lib/analytics/server/secrets.server";
import { type BotRow, loadBots, maxFromRow, telegramFromRow } from "./api.server";
import { resetMessengerBots } from "./worker.server";

/**
 * «Управление» → «Портал» → «Мессенджеры» (суперадминистратор): токены ботов
 * Telegram и MAX шифрует сервер (ANALYTICS_SECRETS_KEY), проверяет бота
 * (getMe / GET /me) и включает приём: Telegram — опрос getUpdates (вебхук
 * снимается), MAX — подписка вебхука на `<ADMIN_APP_URL>/api/messenger-bot/max`
 * со случайным секретом (в базе — только его SHA-256). Права проверяет база
 * от имени человека (`messenger_admin_overview` — только `portal.admin`).
 */

export type MessengerServerConfig = {
  ready: boolean;
  problems: string[];
  webhookUrl: string | null;
};

const webhookUrl = () => {
  const base = (process.env.ADMIN_APP_URL ?? "").replace(/\/+$/, "");
  return base.startsWith("https://") ? `${base}/api/messenger-bot/max` : null;
};

async function requireAdmin(supabase: {
  rpc: (fn: string) => PromiseLike<{ error: { message: string } | null }>;
}) {
  const { error } = await supabase.rpc("messenger_admin_overview");
  if (error) throw new Error("forbidden");
}

export const getMessengerBotsConfig = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<MessengerServerConfig> => {
    await requireAdmin(context.supabase);
    const problems: string[] = [];
    if (!hasSupabaseAdmin()) problems.push("Не задан APP_SUPABASE_SERVICE_KEY.");
    if (!secretsReady())
      problems.push("Не задан ANALYTICS_SECRETS_KEY — токены ботов не зашифровать.");
    if (!webhookUrl())
      problems.push("ADMIN_APP_URL не задан или не https — MAX не сможет принимать вход в бота.");
    return { ready: problems.length === 0, problems, webhookUrl: webhookUrl() };
  });

const saveInput = z
  .object({
    messenger: z.enum(["telegram", "max"]),
    enabled: z.boolean(),
    token: z.string().trim().max(500).optional(),
    gatewayUrl: z
      .string()
      .trim()
      .max(300)
      .refine((v) => v === "" || /^https:\/\/\S+$/.test(v), "Адрес шлюза — https://…")
      .optional(),
    gatewaySecret: z.string().trim().max(300).optional(),
  })
  .strict();

export const saveMessengerBot = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) => saveInput.parse(data))
  .handler(async ({ context, data }): Promise<{ username: string | null; name: string | null }> => {
    await requireAdmin(context.supabase);
    if (!hasSupabaseAdmin() || !secretsReady()) throw new Error("messenger_server_not_ready");
    const admin = getSupabaseAdmin();
    const current = (await loadBots()).find((b) => b.messenger === data.messenger);
    if (!current) throw new Error("messenger_off");

    const row: BotRow = { ...current };
    const patch: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
      updated_by: context.userId,
    };
    if (data.token) {
      row.token_cipher = encryptSecret(data.token);
      patch.token_cipher = row.token_cipher;
      patch.poll_offset = null;
      row.poll_offset = null;
    }
    if (data.messenger === "telegram") {
      if (data.gatewayUrl !== undefined) {
        row.gateway_url = data.gatewayUrl || null;
        patch.gateway_url = row.gateway_url;
      }
      if (data.gatewaySecret !== undefined) {
        row.gateway_secret_cipher = data.gatewaySecret ? encryptSecret(data.gatewaySecret) : null;
        patch.gateway_secret_cipher = row.gateway_secret_cipher;
      }
    }
    if (data.enabled && !row.token_cipher) throw new Error("messenger_no_token");

    if (row.token_cipher) {
      try {
        if (data.messenger === "telegram") {
          const api = telegramFromRow(row);
          const me = await api.me();
          Object.assign(patch, { bot_id: me.id, bot_username: me.username, bot_name: me.name });
          if (data.enabled) {
            await api.deleteWebhook();
            await api.setCommands();
          }
        } else {
          const api = maxFromRow(row);
          const me = await api.me();
          Object.assign(patch, { bot_id: me.id, bot_username: me.username, bot_name: me.name });
          const url = webhookUrl();
          if (data.enabled) {
            if (!url) throw new Error("ADMIN_APP_URL не задан или не https");
            const secret = randomBytes(24).toString("hex");
            // Прежняя подписка на этот адрес заменяется новой (с новым секретом).
            await api.unsubscribe(url).catch(() => undefined);
            await api.subscribe(url, secret);
            patch.webhook_secret_hash = createHash("sha256").update(secret).digest("hex");
          } else if (url && current.enabled) {
            await api.unsubscribe(url).catch(() => undefined);
          }
        }
        patch.last_ok_at = new Date().toISOString();
        patch.last_error = null;
      } catch (e) {
        throw new Error(`messenger_check_failed: ${(e as Error).message}`);
      }
    }
    patch.enabled = data.enabled;
    const { error } = await admin
      .from("messenger_bots")
      .update(patch)
      .eq("messenger", data.messenger);
    if (error) throw new Error(error.message);
    resetMessengerBots();
    return {
      username: (patch.bot_username as string | undefined) ?? current.bot_username,
      name: (patch.bot_name as string | undefined) ?? current.bot_name,
    };
  });

/** «Проверить»: бот отвечает? */
export const checkMessengerBot = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) =>
    z
      .object({ messenger: z.enum(["telegram", "max"]) })
      .strict()
      .parse(data),
  )
  .handler(
    async ({
      context,
      data,
    }): Promise<{ ok: boolean; error: string | null; username: string | null }> => {
      await requireAdmin(context.supabase);
      if (!hasSupabaseAdmin() || !secretsReady()) throw new Error("messenger_server_not_ready");
      const row = (await loadBots()).find((b) => b.messenger === data.messenger);
      if (!row?.token_cipher) return { ok: false, error: "Токен не задан", username: null };
      const admin = getSupabaseAdmin();
      try {
        const api = data.messenger === "telegram" ? telegramFromRow(row) : maxFromRow(row);
        const me = await api.me();
        let note: string | null = null;
        if (data.messenger === "max" && row.enabled) {
          const subs = await maxFromRow(row).subscriptions();
          const url = webhookUrl();
          if (url && !subs.includes(url))
            note = "Вебхук MAX не подписан — нажмите «Сохранить» ещё раз.";
        }
        await admin
          .from("messenger_bots")
          .update({
            bot_username: me.username,
            bot_name: me.name,
            last_ok_at: new Date().toISOString(),
            last_error: note,
            ...(note ? { last_error_at: new Date().toISOString() } : {}),
          })
          .eq("messenger", data.messenger);
        return { ok: !note, error: note, username: me.username };
      } catch (e) {
        const message = (e as Error).message;
        await admin
          .from("messenger_bots")
          .update({ last_error: message.slice(0, 500), last_error_at: new Date().toISOString() })
          .eq("messenger", data.messenger);
        return { ok: false, error: message, username: null };
      }
    },
  );
