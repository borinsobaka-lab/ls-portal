/**
 * Google Календарь — серверные функции страницы «Календарь» → «Интеграция»
 * (db/migrations/2026-12-16_zz_calendar_google.sql). Подключить: ссылка входа
 * Google с одноразовым state (10 минут, только этому человеку), возврат —
 * `routes/api/calendar/google/callback.ts`. Синхронизировать сейчас и
 * отключить (с удалением выгруженного из Google). Настройки браузер
 * сохраняет сам — RPC `cal_google_settings_save`.
 */
import { createServerFn } from "@tanstack/react-start";
import { randomBytes } from "node:crypto";
import { z } from "zod";

import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { getSupabaseAdmin } from "@/integrations/supabase/client.server";

import {
  forgetAccessToken,
  googleAccessToken,
  googleAuthorizationUrl,
  googleCalendarConfigured,
  googleDeleteCalendar,
  googleDeleteEvent,
  googleRevoke,
  googleStateHash,
} from "./google-api.server";
import { kickGoogleSync } from "./google-sync.server";

/** Включена ли интеграция на этом сервере. */
export const getGoogleCalendarConfig = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async () => ({ enabled: googleCalendarConfigured() }));

/** Ссылка входа Google. */
export const startGoogleCalendarConnect = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    if (!googleCalendarConfigured()) throw new Error("cal_google_disabled");
    // Только человек портала (заблокированный — нет): база проверит сама.
    const { error: portalError } = await context.supabase.rpc("cal_google_get");
    if (portalError) throw new Error(portalError.message);
    const admin = getSupabaseAdmin();
    await admin
      .from("cal_google_oauth_states")
      .delete()
      .lte("expires_at", new Date().toISOString());
    const state = randomBytes(32).toString("base64url");
    const { error } = await admin.from("cal_google_oauth_states").insert({
      state_hash: googleStateHash(state),
      user_id: context.userId,
      expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
    });
    if (error) throw new Error(error.message);
    const { data: account } = await admin
      .from("cal_google_accounts")
      .select("google_email")
      .eq("user_id", context.userId)
      .maybeSingle();
    return {
      url: googleAuthorizationUrl(
        state,
        (account as { google_email?: string } | null)?.google_email,
      ),
    };
  });

/** «Синхронизировать сейчас». */
export const syncGoogleCalendarNow = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { error } = await context.supabase.rpc("cal_google_sync_request");
    if (error) throw new Error(error.message);
    await kickGoogleSync();
    return { ok: true };
  });

/** Отключить: по желанию убрать выгруженное из Google, отозвать доступ, стереть у нас. */
export const disconnectGoogleCalendar = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) => z.object({ removeExported: z.boolean() }).strict().parse(data))
  .handler(async ({ context, data }) => {
    const admin = getSupabaseAdmin();
    const { data: row, error } = await admin
      .from("cal_google_accounts")
      .select("token_cipher, own_calendar_id")
      .eq("user_id", context.userId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!row) return { ok: true, removed: 0 };
    const account = row as { token_cipher: string; own_calendar_id: string | null };
    let removed = 0;
    if (data.removeExported && googleCalendarConfigured()) {
      try {
        const token = await googleAccessToken(context.userId, account.token_cipher);
        // Календарь «LadyFitPro» — удаляется целиком, остальное — по одному.
        if (account.own_calendar_id) await googleDeleteCalendar(token, account.own_calendar_id);
        const { data: links } = await admin
          .from("cal_google_links")
          .select("gcal_id, gevent_id")
          .eq("user_id", context.userId)
          .neq("gcal_id", account.own_calendar_id ?? "")
          .limit(500);
        for (const l of (links ?? []) as { gcal_id: string; gevent_id: string }[]) {
          await googleDeleteEvent(token, l.gcal_id, l.gevent_id);
          removed++;
        }
      } catch (e) {
        // Google недоступен или доступ уже отозван — отключаем всё равно.
        console.error("[google] disconnect:", e instanceof Error ? e.message : e);
      }
    }
    await googleRevoke(account.token_cipher);
    forgetAccessToken(context.userId);
    const { error: delError } = await admin
      .from("cal_google_accounts")
      .delete()
      .eq("user_id", context.userId);
    if (delError) throw new Error(delError.message);
    return { ok: true, removed };
  });
