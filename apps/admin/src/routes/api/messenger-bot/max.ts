import { createHash, timingSafeEqual } from "node:crypto";

import { createFileRoute } from "@tanstack/react-router";

import { getSupabaseAdmin, hasSupabaseAdmin } from "@/integrations/supabase/client.server";
import { maxUpdateKey } from "@/lib/messengers/logic";

// Вебхук бота MAX (уведомления в MAX, db/migrations/2026-12-17_zzzz_messenger_notifications.sql):
// без входа — граница здесь секрет подписки (заголовок X-Max-Bot-Api-Secret,
// в базе — его SHA-256). Событие кладётся в очередь `messenger_inbox` и
// разбирается фоновым циклом; MAX ждёт ответ 200 за 30 с.
const MAX_BYTES = 256 * 1024;

export const Route = createFileRoute("/api/messenger-bot/max")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const reply = (status: number) =>
          new Response(status === 200 ? "ok" : "error", {
            status,
            headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
          });
        if (!hasSupabaseAdmin()) return reply(503);
        const secret = request.headers.get("x-max-bot-api-secret") ?? "";
        if (!secret) return reply(401);
        const admin = getSupabaseAdmin();
        const { data: bot } = await admin
          .from("messenger_bots")
          .select("enabled, webhook_secret_hash")
          .eq("messenger", "max")
          .maybeSingle();
        const row = bot as { enabled: boolean; webhook_secret_hash: string | null } | null;
        const got = createHash("sha256").update(secret).digest();
        const want = row?.webhook_secret_hash ? Buffer.from(row.webhook_secret_hash, "hex") : null;
        if (!row?.enabled || !want || want.length !== got.length || !timingSafeEqual(want, got))
          return reply(401);

        const reader = request.body?.getReader();
        const chunks: Uint8Array[] = [];
        let size = 0;
        while (reader) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.length;
          if (size > MAX_BYTES) {
            await reader.cancel();
            return reply(413);
          }
          chunks.push(value);
        }
        let payload: unknown;
        try {
          payload = JSON.parse(new TextDecoder().decode(Buffer.concat(chunks)));
        } catch {
          return reply(400);
        }
        const { error } = await admin.rpc("messenger_inbox_add", {
          p_messenger: "max",
          p_key: maxUpdateKey(payload),
          p_payload: payload,
        });
        if (error) {
          console.error("[messenger-bot] вебхук MAX", error.message);
          return reply(500);
        }
        return reply(200);
      },
    },
  },
});
