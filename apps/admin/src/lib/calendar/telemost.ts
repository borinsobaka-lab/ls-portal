/**
 * Яндекс Телемост в «Календаре» — логика без сети (+ тест telemost.test.ts).
 * Сервер — telemost-api.server.ts и telemost-sync.server.ts, база —
 * db/migrations/2026-12-26_y_calendar_telemost.sql.
 */

/** Ссылка встречи — только https и только Телемост: её открывают участники. */
export function telemostJoinUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 1000) return null;
  try {
    const u = new URL(raw);
    const ok = /^telemost(\.360)?\.yandex\.[a-z]{2,3}$/.test(u.hostname);
    return u.protocol === "https:" && ok ? u.href : null;
  } catch {
    return null;
  }
}

const DAY = 86_400_000;

/**
 * До какого момента действует ключ Яндекса и когда его продлить. Ключ
 * обновления живёт столько же, сколько основной, поэтому продлеваем заранее:
 * на середине срока, но не реже раза в три месяца (совет Яндекса).
 */
export function telemostTokenTimes(expiresInSec: number, now = Date.now()) {
  const ttl = Math.max(120, expiresInSec) * 1000;
  return {
    // Десять лет — предел: дальше дата в базе не нужна.
    until: new Date(now + Math.min(ttl - 60_000, 3650 * DAY)).toISOString(),
    refreshAt: new Date(now + Math.min(ttl / 2, 90 * DAY)).toISOString(),
  };
}

/** Итог входа (`?telemost=…` страницы «Интеграция» и окно входа). */
export const TELEMOST_RESULT_TEXT: Record<string, string> = {
  ok: "Яндекс Телемост подключён",
  denied: "Вы не разрешили доступ к Телемосту — подключение отменено",
  expired: "Время входа истекло — нажмите «Подключить» ещё раз",
  organization:
    "Яндекс разрешает создавать встречи из портала только аккаунтам организации в Яндекс 360 для бизнеса. Войдите в такой аккаунт",
  failed: "Не удалось подключить Телемост. Попробуйте ещё раз",
};

/** Окно входа сообщает форме события, что оно закончило (BroadcastChannel). */
export const TELEMOST_CHANNEL = "portal-calendar-telemost";
