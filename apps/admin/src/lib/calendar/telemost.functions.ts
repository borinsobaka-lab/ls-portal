/**
 * Яндекс Телемост в «Календаре» — серверные функции: вход (ссылка OAuth с
 * одноразовым state, 10 минут), отключение и «создать ссылку события сейчас».
 * Возврат из входа — `routes/api/calendar/telemost/callback.ts`, схема —
 * db/migrations/2026-12-26_v_calendar_telemost.sql.
 */
import { createServerFn } from "@tanstack/react-start";
import { randomBytes } from "node:crypto";
import { z } from "zod";

import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { getSupabaseAdmin } from "@/integrations/supabase/client.server";

import {
  telemostAccessToken,
  telemostAuthorizationUrl,
  telemostConfigured,
  telemostRevoke,
  telemostStateHash,
} from "./telemost-api.server";
import { syncTelemostEvent } from "./telemost-sync.server";

/** Включена ли интеграция на этом сервере. */
export const getTelemostConfig = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async () => ({ enabled: telemostConfigured() }));

/** Ссылка входа; `popup` — из формы события, в отдельном окне. */
export const startTelemostConnect = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) => z.object({ popup: z.boolean() }).strict().parse(data))
  .handler(async ({ context, data }) => {
    if (!telemostConfigured()) throw new Error("cal_telemost_disabled");
    // Только человек портала (заблокированный — нет): база проверит сама.
    const { error: portalError } = await context.supabase.rpc("cal_telemost_get");
    if (portalError) throw new Error(portalError.message);
    const admin = getSupabaseAdmin();
    await admin
      .from("cal_telemost_oauth_states")
      .delete()
      .lte("expires_at", new Date().toISOString());
    const state = randomBytes(32).toString("base64url");
    const { error } = await admin.from("cal_telemost_oauth_states").insert({
      state_hash: telemostStateHash(state),
      user_id: context.userId,
      popup: data.popup,
      expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
    });
    if (error) throw new Error(error.message);
    return { url: telemostAuthorizationUrl(state) };
  });

/** Отключить: отозвать доступ, стереть ключи. Созданные ссылки продолжают работать. */
export const disconnectTelemost = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    if (telemostConfigured()) {
      try {
        await telemostRevoke(await telemostAccessToken(context.userId));
      } catch (e) {
        // Яндекс недоступен или доступ уже отозван — отключаем всё равно.
        console.error("[telemost] disconnect:", e instanceof Error ? e.message : e);
      }
    }
    const { error } = await getSupabaseAdmin()
      .from("cal_telemost_accounts")
      .delete()
      .eq("user_id", context.userId);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

/** Ссылка Телемоста события — сейчас, не дожидаясь фонового цикла (кто видит событие). */
export const syncEventTelemost = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) => z.object({ eventId: z.string().uuid() }).strict().parse(data))
  .handler(async ({ context, data }): Promise<{ url: string | null }> => {
    const join = async () => {
      const { data: r, error } = await context.supabase.rpc("cal_event_call_join", {
        p_id: data.eventId,
      });
      if (error) throw new Error(error.message);
      const j = r as { provider: string; link: string | null };
      return j.provider === "telemost" ? j.link : null;
    };
    await join();
    await syncTelemostEvent(data.eventId);
    return { url: await join() };
  });
