import { createFileRoute } from "@tanstack/react-router";

import { getSupabaseAdmin } from "@/integrations/supabase/client.server";
import { oauthBack, oauthClosing } from "@/lib/calendar/oauth-window.server";
import { ZOOM_CHANNEL, ZOOM_RESULT_TEXT } from "@/lib/calendar/zoom";
import {
  zoomConfigured,
  zoomExchangeCode,
  zoomMe,
  zoomStateHash,
  zoomTokenColumns,
} from "@/lib/calendar/zoom-api.server";

// Возврат из входа Zoom. Сессия портала тут не видна (она в браузере), человека
// даёт одноразовый state из `cal_zoom_oauth_states` (10 минут). Вход начали на
// странице «Интеграция» — итог туда же (`?zoom=ok`); из формы события — окно
// входа сообщает итог форме и закрывается.
export const Route = createFileRoute("/api/calendar/zoom/callback")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        let popup = false;
        const back = (result: string) =>
          popup
            ? oauthClosing({
                title: "Zoom",
                texts: ZOOM_RESULT_TEXT,
                channel: ZOOM_CHANNEL,
                result,
              })
            : oauthBack("zoom", result);
        if (!zoomConfigured()) return back("failed");
        const q = new URL(request.url).searchParams;
        const state = q.get("state") ?? "";
        const code = q.get("code") ?? "";
        const admin = getSupabaseAdmin();

        // state — одноразовый: забираем и удаляем сразу.
        let userId: string | null = null;
        if (state && state.length <= 200) {
          const { data } = await admin
            .from("cal_zoom_oauth_states")
            .delete()
            .eq("state_hash", zoomStateHash(state))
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
          const tokens = await zoomExchangeCode(code);
          const me = await zoomMe(tokens.access);
          const now = new Date().toISOString();
          const { error } = await admin.from("cal_zoom_accounts").upsert(
            {
              user_id: userId,
              zoom_user_id: me.id,
              zoom_email: me.email,
              ...zoomTokenColumns(tokens),
              token_lease_until: null,
              status: "ok",
              last_error: null,
              connected_at: now,
              updated_at: now,
            },
            { onConflict: "user_id" },
          );
          if (error) throw new Error(error.message);
          // Встречи, которые ждали подключения, — сразу.
          await admin
            .from("cal_zoom_meetings")
            .update({ retry_at: null, attempts: 0, last_error: null })
            .eq("user_id", userId)
            .not("dirty_at", "is", null);
          return back("ok");
        } catch (e) {
          console.error("[zoom] connect:", e instanceof Error ? e.message : e);
          return back("failed");
        }
      },
    },
  },
});
