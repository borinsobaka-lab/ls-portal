import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { getSupabaseAdmin, hasSupabaseAdmin } from "@/integrations/supabase/client.server";
import {
  createSpeakRoom,
  deleteSpeakRoom,
  kinescopeConfigured,
} from "@/lib/chats/kinescope.server";

import type { CallProvider } from "./types";

/**
 * Звонок события календаря (db/migrations/2026-12-17_zzzzzzzz_calendar_event_color_call.sql).
 * Проверки — в базе от имени человека (`cal_event_call_join`: видит событие,
 * звонок включён). Комнаты ещё нет — сервер создаёт комнату Kinescope Speak и
 * сервис-ключом пишет её в событие (`cal_event_call_set_room`); если её успел
 * создать другой участник — свою удаляем и отдаём общую.
 */
export const joinEventCall = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) => z.object({ eventId: z.string().uuid() }).strict().parse(data))
  .handler(
    async ({ context, data }): Promise<{ link: string; title: string; provider: CallProvider }> => {
      const { data: joined, error } = await context.supabase.rpc("cal_event_call_join", {
        p_id: data.eventId,
      });
      if (error) throw new Error(error.message);
      const result = joined as {
        title: string;
        provider: CallProvider;
        link: string | null;
        needs_room: boolean;
      };
      const { title, provider } = result;
      if (result.link) return { link: result.link, title, provider };
      if (provider !== "meet") throw new Error(`cal_${provider}_pending`);
      if (!kinescopeConfigured() || !hasSupabaseAdmin()) throw new Error("chat_call_disabled");

      const admin = getSupabaseAdmin();
      const room = await createSpeakRoom(`Встреча: ${result.title}`);
      const { data: set, error: setError } = await admin.rpc("cal_event_call_set_room", {
        p_id: data.eventId,
        p_room_id: room.id,
        p_link: room.link,
      });
      if (setError) {
        await deleteSpeakRoom(room.id).catch(() => {});
        throw new Error(setError.message);
      }
      const saved = set as { link: string | null; used: boolean };
      if (!saved.used) await deleteSpeakRoom(room.id).catch(() => {});
      if (!saved.link) throw new Error("cal_call_off");
      return { link: saved.link, title, provider };
    },
  );
