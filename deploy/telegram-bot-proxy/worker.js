/**
 * Шлюз Bot API Telegram для бота уведомлений портала (Telegram и MAX, DEPLOY.md,
 * шаг 22) — Cloudflare Worker. С сервера в России api.telegram.org бывает
 * недоступен; портал шлёт запросы сюда, Worker — в Telegram.
 *
 * Запросы портала — как к api.telegram.org: POST /bot<токен>/<метод> (JSON
 * или multipart с файлом) и GET /file/bot<токен>/<путь> (скачать файл), плюс
 * заголовок `X-Gateway-Secret: <GATEWAY_SECRET>`. Ответ Telegram — как есть.
 * Разрешены только методы, которыми пользуется портал.
 *
 * Secrets Worker (Settings → Variables and Secrets, тип Secret):
 * GATEWAY_SECRET — не короче 24 символов (`openssl rand -hex 24`), тот же —
 * в портале («Управление» → «Портал» → «Мессенджеры» → «Секрет шлюза»);
 * BOT_TOKEN — необязательно: если задан, шлюз пропускает только этого бота.
 * Значения в репозиторий не попадают.
 */
const METHODS = new Set([
  "getMe",
  "getUpdates",
  "deleteWebhook",
  "setMyCommands",
  "getFile",
  "sendMessage",
  "sendPhoto",
  "sendVideo",
  "sendVoice",
  "sendAudio",
  "sendDocument",
  "editMessageText",
  "editMessageCaption",
  "editMessageReplyMarkup",
  "deleteMessage",
  "answerCallbackQuery",
]);

const json = (body, status) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

/** Сравнение без утечки по времени: SHA-256 обеих строк и XOR байтов. */
async function same(a, b) {
  const enc = new TextEncoder();
  const [x, y] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const u = new Uint8Array(x);
  const v = new Uint8Array(y);
  let diff = 0;
  for (let i = 0; i < u.length; i++) diff |= u[i] ^ v[i];
  return diff === 0;
}

export default {
  async fetch(request, env) {
    const secret = env.GATEWAY_SECRET || "";
    if (secret.length < 24) return json({ ok: false, description: "gateway not configured" }, 500);
    if (!(await same(request.headers.get("X-Gateway-Secret") || "", secret)))
      return json({ ok: false, description: "forbidden" }, 403);

    const url = new URL(request.url);
    const api = url.pathname.match(/^\/bot([0-9]+:[A-Za-z0-9_-]+)\/([A-Za-z]+)$/);
    const file = url.pathname.match(/^\/file\/bot([0-9]+:[A-Za-z0-9_-]+)\/([A-Za-z0-9_./-]+)$/);
    const token = api?.[1] ?? file?.[1];
    if (!token) return json({ ok: false, description: "not found" }, 404);
    if (env.BOT_TOKEN && !(await same(token, env.BOT_TOKEN)))
      return json({ ok: false, description: "forbidden" }, 403);

    if (file) {
      if (request.method !== "GET") return json({ ok: false, description: "method" }, 405);
      if (file[2].includes("..")) return json({ ok: false, description: "not found" }, 404);
      const res = await fetch(`https://api.telegram.org/file/bot${token}/${file[2]}`);
      return new Response(res.body, {
        status: res.status,
        headers: { "Content-Type": res.headers.get("Content-Type") || "application/octet-stream" },
      });
    }
    if (request.method !== "POST") return json({ ok: false, description: "method" }, 405);
    if (!METHODS.has(api[2])) return json({ ok: false, description: "method not allowed" }, 403);
    const res = await fetch(`https://api.telegram.org/bot${token}/${api[2]}`, {
      method: "POST",
      headers: { "Content-Type": request.headers.get("Content-Type") || "application/json" },
      body: request.body,
    });
    return new Response(res.body, {
      status: res.status,
      headers: { "Content-Type": "application/json" },
    });
  },
};
