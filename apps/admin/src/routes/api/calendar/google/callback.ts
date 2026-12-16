import { createFileRoute } from "@tanstack/react-router";

import { getSupabaseAdmin } from "@/integrations/supabase/client.server";
import { encryptSecret } from "@/lib/analytics/server/secrets.server";
import {
  googleCalendarConfigured,
  googleCalendars,
  googleExchangeCode,
  googleStateHash,
  portalUrl,
} from "@/lib/calendar/google-api.server";
import { kickGoogleSync } from "@/lib/calendar/google-sync.server";

// Возврат из входа Google («Календарь» → «Интеграция» → «Подключить»). Сессия
// портала тут не видна (она в браузере), человека даёт одноразовый state из
// `cal_google_oauth_states` (10 минут). Итог — обратно на страницу
// интеграции: `?google=ok` или причина ошибки.
export const Route = createFileRoute("/api/calendar/google/callback")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const back = (result: string) =>
          new Response(null, {
            status: 302,
            headers: {
              Location: `${portalUrl() ?? ""}/calendar/integration?google=${result}`,
              "Cache-Control": "no-store",
            },
          });
        if (!googleCalendarConfigured()) return back("failed");
        const q = new URL(request.url).searchParams;
        const state = q.get("state") ?? "";
        const code = q.get("code") ?? "";
        const admin = getSupabaseAdmin();

        // state — одноразовый: забираем и удаляем сразу.
        let userId: string | null = null;
        if (state && state.length <= 200) {
          const { data } = await admin
            .from("cal_google_oauth_states")
            .delete()
            .eq("state_hash", googleStateHash(state))
            .gt("expires_at", new Date().toISOString())
            .select("user_id");
          userId = (data as { user_id: string }[] | null)?.[0]?.user_id ?? null;
        }
        if (q.get("error")) return back(q.get("error") === "access_denied" ? "denied" : "failed");
        if (!userId) return back("expired");
        if (!code || code.length > 4000) return back("failed");

        try {
          const { refreshToken, accessToken } = await googleExchangeCode(code);
          if (!refreshToken) return back("no_token");
          const { data: prev } = await admin
            .from("cal_google_accounts")
            .select("google_email, own_calendar_id, import_calendar_ids")
            .eq("user_id", userId)
            .maybeSingle();
          const before = prev as {
            google_email: string | null;
            own_calendar_id: string | null;
            import_calendar_ids: string[];
          } | null;
          const calendars = await googleCalendars(accessToken, before?.own_calendar_id ?? null);
          const primary = calendars.find((c) => c.primary);
          const email = primary?.id ?? null;
          const sameAccount = !!before && before.google_email === email;
          const now = new Date().toISOString();

          if (before && !sameAccount) {
            // Другой аккаунт Google — прежние связи и загруженное не про него.
            await admin.from("cal_google_links").delete().eq("user_id", userId);
            await admin.from("cal_google_events").delete().eq("user_id", userId);
          }
          const { error } = await admin.from("cal_google_accounts").upsert(
            {
              user_id: userId,
              google_email: email,
              token_cipher: encryptSecret(refreshToken),
              google_calendars: calendars,
              ...(sameAccount
                ? {}
                : {
                    import_calendar_ids: primary ? [primary.id] : [],
                    own_calendar_id: null,
                    connected_at: now,
                  }),
              status: "ok",
              last_error: null,
              import_due_at: now,
              export_dirty_at: now,
              export_retry_at: null,
              updated_at: now,
            },
            { onConflict: "user_id" },
          );
          if (error) throw new Error(error.message);
          await kickGoogleSync();
          return back("ok");
        } catch (e) {
          console.error("[google] connect:", e instanceof Error ? e.message : e);
          return back("failed");
        }
      },
    },
  },
});
