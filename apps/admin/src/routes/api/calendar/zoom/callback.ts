import { createFileRoute } from "@tanstack/react-router";

import { getSupabaseAdmin } from "@/integrations/supabase/client.server";
import { portalUrl } from "@/lib/calendar/google-api.server";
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
        const back = (result: string) => (popup ? closing(result) : redirect(result));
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

function redirect(result: string) {
  return new Response(null, {
    status: 302,
    headers: {
      Location: `${portalUrl() ?? ""}/calendar/integration?zoom=${result}`,
      "Cache-Control": "no-store",
    },
  });
}

/** `result` — только ключ ZOOM_RESULT_TEXT, введённого человеком в странице нет. */
function closing(result: string) {
  const text = ZOOM_RESULT_TEXT[result] ?? ZOOM_RESULT_TEXT.failed;
  return new Response(
    `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Zoom</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;font:16px/1.5 system-ui,sans-serif;background:#f5f6f8;color:#1a2027;text-align:center;padding:24px;box-sizing:border-box}p{margin:0 0 4px}small{color:#6b7280;font-size:14px}</style></head>
<body><div><p><b>${text}</b></p><small>Это окно можно закрыть и вернуться к событию.</small></div>
<script>try{new BroadcastChannel(${JSON.stringify(ZOOM_CHANNEL)}).postMessage(${JSON.stringify(result)})}catch(e){}setTimeout(function(){window.close()},${result === "ok" ? 600 : 4000})</script></body></html>`,
    {
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
    },
  );
}
