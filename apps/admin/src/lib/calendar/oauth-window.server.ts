/**
 * Ответ страницы возврата из входа Zoom и Телемоста: вход начали на странице
 * «Интеграция» — итог туда же; из формы события — окно входа сообщает итог
 * форме (BroadcastChannel) и закрывается.
 */
import { portalUrl } from "./google-api.server";

export function oauthBack(service: "zoom" | "telemost", result: string) {
  return new Response(null, {
    status: 302,
    headers: {
      Location: `${portalUrl() ?? ""}/calendar/integration?${service}=${result}`,
      "Cache-Control": "no-store",
    },
  });
}

/** `result` — только ключ `texts`, введённого человеком в странице нет. */
export function oauthClosing(p: {
  title: string;
  texts: Record<string, string>;
  channel: string;
  result: string;
}) {
  const text = p.texts[p.result] ?? p.texts.failed;
  return new Response(
    `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${p.title}</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;font:16px/1.5 system-ui,sans-serif;background:#f5f6f8;color:#1a2027;text-align:center;padding:24px;box-sizing:border-box}p{margin:0 0 4px}small{color:#6b7280;font-size:14px}</style></head>
<body><div><p><b>${text}</b></p><small>Это окно можно закрыть и вернуться к событию.</small></div>
<script>try{new BroadcastChannel(${JSON.stringify(p.channel)}).postMessage(${JSON.stringify(p.result)})}catch(e){}${p.result === "ok" ? "setTimeout(function(){window.close()},600)" : ""}</script></body></html>`,
    { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } },
  );
}
