import { createFileRoute } from "@tanstack/react-router";

import { getSupabaseAdmin } from "@/integrations/supabase/client.server";
import { oauthBack, oauthClosing } from "@/lib/calendar/oauth-window.server";
import { TELEMOST_CHANNEL, TELEMOST_RESULT_TEXT } from "@/lib/calendar/telemost";
import {
  isTelemostRestricted,
  telemostConfigured,
  telemostCreateWith,
  telemostExchangeCode,
  telemostMe,
  telemostRevoke,
  telemostStateHash,
  telemostTokenColumns,
} from "@/lib/calendar/telemost-api.server";

// Возврат из входа Яндекса — как у Zoom (routes/api/calendar/zoom/callback.ts):
// человека даёт одноразовый state из `cal_telemost_oauth_states` (10 минут).
export const Route = createFileRoute("/api/calendar/telemost/callback")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        let popup = false;
        const back = (result: string) =>
          popup
            ? oauthClosing({
                title: "Яндекс Телемост",
                texts: TELEMOST_RESULT_TEXT,
                channel: TELEMOST_CHANNEL,
                result,
              })
            : oauthBack("telemost", result);
        if (!telemostConfigured()) return back("failed");
        const q = new URL(request.url).searchParams;
        const state = q.get("state") ?? "";
        const code = q.get("code") ?? "";
        const admin = getSupabaseAdmin();

        // state — одноразовый: забираем и удаляем сразу.
        let userId: string | null = null;
        if (state && state.length <= 200) {
          const { data } = await admin
            .from("cal_telemost_oauth_states")
            .delete()
            .eq("state_hash", telemostStateHash(state))
            .gt("expires_at", new Date().toISOString())
            .select("user_id, popup");
          const row = (data as { user_id: string; popup: boolean }[] | null)?.[0];
          userId = row?.user_id ?? null;
          popup = row?.popup ?? false;
        }
        if (q.get("error")) return back(q.get("error") === "access_denied" ? "denied" : "failed");
        if (!userId) return back("expired");
        if (!code || code.length > 4000) return back("failed");

        try {
          const tokens = await telemostExchangeCode(code);
          // Пробная встреча: личному аккаунту Яндекс может не дать создавать их
          // через API — лучше сказать об этом сейчас, чем в первом событии.
          try {
            await telemostCreateWith(tokens.access);
          } catch (e) {
            await telemostRevoke(tokens.access);
            if (isTelemostRestricted(e)) return back("organization");
            throw e;
          }
          const me = await telemostMe(tokens.access);
          const now = new Date().toISOString();
          const { error } = await admin.from("cal_telemost_accounts").upsert(
            {
              user_id: userId,
              yandex_user_id: me.id,
              yandex_login: me.login,
              ...telemostTokenColumns(tokens),
              token_lease_until: null,
              status: "ok",
              last_error: null,
              connected_at: now,
              updated_at: now,
            },
            { onConflict: "user_id" },
          );
          if (error) throw new Error(error.message);
          // Ссылки, которые ждали подключения, — сразу.
          await admin
            .from("cal_telemost_meetings")
            .update({ retry_at: null, attempts: 0, last_error: null })
            .eq("user_id", userId)
            .is("join_url", null);
          return back("ok");
        } catch (e) {
          console.error("[telemost] connect:", e instanceof Error ? e.message : e);
          return back("failed");
        }
      },
    },
  },
});
