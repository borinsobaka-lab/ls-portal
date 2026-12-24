import { createFileRoute } from "@tanstack/react-router";

import { getSupabaseAdmin, hasSupabaseAdmin } from "@/integrations/supabase/client.server";

// «Отклонить» в уведомлении о видеозвонке (public/sw.js): у service worker нет
// входа человека, поэтому граница — id доставки пуша: случайный uuid, который
// знает только получившее пуш устройство. Отклоняет база — только звонок этого
// уведомления и только пока он звонит (chat_call_decline_push).
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export const Route = createFileRoute("/api/call-decline")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const reply = (status: number) =>
          new Response(null, { status, headers: { "Cache-Control": "no-store" } });
        if (!hasSupabaseAdmin()) return reply(503);
        const id = (await request.text().catch(() => "")).slice(0, 100).trim();
        if (!UUID.test(id)) return reply(400);
        const { error } = await getSupabaseAdmin().rpc("chat_call_decline_push", {
          p_delivery: id,
        });
        return reply(error ? 500 : 204);
      },
    },
  },
});
