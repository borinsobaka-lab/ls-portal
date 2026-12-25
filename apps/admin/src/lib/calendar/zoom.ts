/**
 * Zoom в «Календаре» — логика без сети: подключение, встреча из события,
 * подписи итогов входа (+ тест zoom.test.ts). Сервер — zoom-api.server.ts и
 * zoom-sync.server.ts, база — db/migrations/2026-12-26_s_calendar_zoom.sql.
 */

/** Подключение Zoom человека (RPC cal_zoom_get; null — не подключён). */
export type ZoomAccount = {
  email: string | null;
  status: "ok" | "revoked";
  last_error: string | null;
  connected_at: string;
  /** Предстоящих событий со встречей в этом Zoom. */
  upcoming: number;
};

/** Событие, встречу которого надо создать или обновить (cal_zoom_claim). */
export type ZoomJob = {
  event_id: string;
  user_id: string;
  meeting_id: string | null;
  /** Метка базы — возвращается в cal_zoom_finish как есть. */
  dirty_at: string;
  title: string;
  starts_at: string;
  ends_at: string;
  all_day: boolean;
  tz: string;
  recurring: boolean;
};

export type ZoomMeetingBody = {
  topic: string;
  type: 2 | 3;
  start_time?: string;
  duration?: number;
  timezone?: string;
  settings: { join_before_host: true; jbh_time: 0; waiting_room: false };
};

/**
 * Тело встречи Zoom. Обычное событие — встреча на своё время (type 2); серия,
 * «весь день» и уже начавшееся — без времени (type 3): ссылка одна на все
 * повторения, а прошлое время Zoom не принимает. Участники входят, не
 * дожидаясь организатора.
 */
export function zoomMeetingBody(
  job: Pick<ZoomJob, "title" | "starts_at" | "ends_at" | "all_day" | "tz" | "recurring">,
  now = new Date(),
): ZoomMeetingBody {
  const start = new Date(job.starts_at);
  const minutes = Math.round((Date.parse(job.ends_at) - start.getTime()) / 60_000);
  const timed = !job.recurring && !job.all_day && start > now;
  return {
    topic: job.title.trim().slice(0, 200) || "Встреча",
    ...(timed
      ? {
          type: 2 as const,
          start_time: start.toISOString().replace(/\.\d{3}Z$/, "Z"),
          duration: Math.min(1440, Math.max(1, minutes)),
          timezone: job.tz,
        }
      : { type: 3 as const }),
    settings: { join_before_host: true, jbh_time: 0, waiting_room: false },
  };
}

/** Ссылка встречи — только https и только Zoom: её открывают участники. */
export function zoomJoinUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 1000) return null;
  try {
    const u = new URL(raw);
    const zoom = /(^|\.)(zoom\.us|zoom\.com|zoomgov\.com|zoom\.com\.cn)$/.test(u.hostname);
    return u.protocol === "https:" && zoom ? u.href : null;
  } catch {
    return null;
  }
}

/** Итог входа Zoom (`?zoom=…` страницы «Интеграция» и окно входа). */
export const ZOOM_RESULT_TEXT: Record<string, string> = {
  ok: "Zoom подключён",
  denied: "Вы не разрешили доступ к Zoom — подключение отменено",
  expired: "Время входа истекло — нажмите «Подключить» ещё раз",
  failed: "Не удалось подключить Zoom. Попробуйте ещё раз",
};

/** Окно входа сообщает форме события, что оно закончило (BroadcastChannel). */
export const ZOOM_CHANNEL = "portal-calendar-zoom";
