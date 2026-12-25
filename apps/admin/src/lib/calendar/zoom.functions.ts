/**
 * Zoom в «Календаре» — серверные функции: вход (ссылка OAuth с одноразовым
 * state, 10 минут), отключение и «создать встречу события сейчас». Возврат из
 * Zoom — `routes/api/calendar/zoom/callback.ts`, схема —
 * db/migrations/2026-12-26_s_calendar_zoom.sql.
 */
import { createServerFn } from "@tanstack/react-start";
import { randomBytes } from "node:crypto";
import { z } from "zod";

import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { getSupabaseAdmin } from "@/integrations/supabase/client.server";

import {
  zoomAccessToken,
  zoomAuthorizationUrl,
  zoomConfigured,
  zoomRevoke,
  zoomStateHash,
} from "./zoom-api.server";
import { purgeZoomOf, syncZoomEvent } from "./zoom-sync.server";

/** Включена ли интеграция на этом сервере. */
export const getZoomConfig = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async () => ({ enabled: zoomConfigured() }));

/** Ссылка входа Zoom; `popup` — из формы события, в отдельном окне. */
export const startZoomConnect = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) => z.object({ popup: z.boolean() }).strict().parse(data))
  .handler(async ({ context, data }) => {
    if (!zoomConfigured()) throw new Error("cal_zoom_disabled");
    // Только человек портала (заблокированный — нет): база проверит сама.
    const { error: portalError } = await context.supabase.rpc("cal_zoom_get");
    if (portalError) throw new Error(portalError.message);
    const admin = getSupabaseAdmin();
    await admin.from("cal_zoom_oauth_states").delete().lte("expires_at", new Date().toISOString());
    const state = randomBytes(32).toString("base64url");
    const { error } = await admin.from("cal_zoom_oauth_states").insert({
      state_hash: zoomStateHash(state),
      user_id: context.userId,
      popup: data.popup,
      expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
    });
    if (error) throw new Error(error.message);
    return { url: zoomAuthorizationUrl(state) };
  });

/** Отключить: доубрать удалённое, отозвать доступ, стереть ключи. Созданные встречи остаются. */
export const disconnectZoom = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    if (zoomConfigured()) {
      try {
        await purgeZoomOf(context.userId);
        await zoomRevoke(await zoomAccessToken(context.userId));
      } catch (e) {
        // Zoom недоступен или доступ уже отозван — отключаем всё равно.
        console.error("[zoom] disconnect:", e instanceof Error ? e.message : e);
      }
    }
    const { error } = await getSupabaseAdmin()
      .from("cal_zoom_accounts")
      .delete()
      .eq("user_id", context.userId);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

/** Встреча Zoom события — сейчас, не дожидаясь фонового цикла (кто видит событие). */
export const syncEventZoom = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) => z.object({ eventId: z.string().uuid() }).strict().parse(data))
  .handler(async ({ context, data }): Promise<{ url: string | null }> => {
    const join = async () => {
      const { data: r, error } = await context.supabase.rpc("cal_event_call_join", {
        p_id: data.eventId,
      });
      if (error) throw new Error(error.message);
      const j = r as { provider: string; link: string | null };
      return j.provider === "zoom" ? j.link : null;
    };
    await join();
    await syncZoomEvent(data.eventId);
    return { url: await join() };
  });
