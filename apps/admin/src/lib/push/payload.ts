/**
 * Содержимое пуша для устройства. Приложение только на русском (решение
 * владельца 2026-12-17): текст — русские колонки уведомления, переводы
 * (`translations`) не читаются. Поля JSON короткие: пуш ограничен ~4 КБ, а
 * русский — по 2 байта на букву. Читает их service worker клиентского
 * приложения (apps/client/public/sw.js).
 */

/**
 * Содержимое пуша до шифрования, байт. Службы доставки принимают до 4096 байт
 * тела (заголовок 86 байт + шифротекст + 17 байт разделителя и тега).
 */
export const MAX_PAYLOAD_BYTES = 3800;

export type PushContent = {
  id: string;
  title: string;
  message: string | null;
  action_url: string | null;
};

export type PushPayload = {
  /** Заголовок. */
  t: string;
  /** Текст. */
  b: string;
  /** Куда ведёт нажатие: раздел приложения (/schedule) или внешняя ссылка. */
  u: string | null;
  /** id уведомления — tag (повтор не дублирует) и лента приложения. */
  n: string;
  /** id доставки — подтверждение показа и нажатия (/api/push-ack). */
  d: string;
  /** Иконка приложения (Android; iOS берёт значок приложения сам). */
  i?: string;
};

const MAX_TITLE = 150;
const MAX_BODY = 600;

/**
 * Ссылка перехода из админки: внешняя (https://…) — как есть, раздел
 * приложения — путь от корня («schedule» → «/schedule»). Пусто — null.
 */
export function normalizeActionUrl(raw: string | null | undefined): string | null {
  const value = (raw ?? "").trim();
  if (!value) return null;
  if (/^https?:\/\//i.test(value)) return value;
  return "/" + value.replace(/^\/+/, "");
}

function clip(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length <= max
    ? text
    : chars
        .slice(0, max - 1)
        .join("")
        .trimEnd() + "…";
}

const bytes = (text: string) => new TextEncoder().encode(text).length;

export function buildPushPayload(n: PushContent, deliveryId: string, icon: string | null): string {
  const payload: PushPayload = {
    t: clip(n.title.trim(), MAX_TITLE),
    b: clip((n.message ?? "").trim(), MAX_BODY),
    u: normalizeActionUrl(n.action_url),
    n: n.id,
    d: deliveryId,
    ...(icon ? { i: icon } : {}),
  };
  let json = JSON.stringify(payload);
  // Длинная ссылка или текст сверх предела — укорачиваем текст. Каждый шаг
  // короче прежнего хотя бы на символ: «…» вместо одного символа не остаётся.
  while (bytes(json) > MAX_PAYLOAD_BYTES && payload.b.length > 0) {
    const next = Math.floor(Array.from(payload.b).length * 0.8);
    payload.b = next < 2 ? "" : clip(payload.b, next);
    json = JSON.stringify(payload);
  }
  if (bytes(json) > MAX_PAYLOAD_BYTES) {
    payload.u = null;
    json = JSON.stringify(payload);
  }
  return json;
}
