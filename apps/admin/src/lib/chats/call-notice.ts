/**
 * Системное уведомление о звонке, пока открытый портал звонит:
 *
 * - вкладка не перед глазами, а этот браузер на пуши не подписан — показываем
 *   его сами (подписан — покажет public/sw.js);
 * - звонок закончился (ответили, отклонили, перестали звонить) — убираем и
 *   своё, и пришедшее пушем «вам звонят»; «Пропущенный» остаётся.
 */
import { hasPushSubscription, readPushPermission } from "@/lib/notifications/push-client";

/** `#answer=<id>` — «Ответить» в уведомлении. */
export function answerCallId(hash: string): string | null {
  return /^#?answer=([0-9a-f-]{36})$/i.exec(hash)?.[1] ?? null;
}

async function registration() {
  return (await navigator.serviceWorker?.getRegistration().catch(() => undefined)) ?? null;
}

export function showCallNotice(callId: string): () => void {
  let over = false;
  const tag = `call:${callId}`;
  const looking = document.visibilityState === "visible" && document.hasFocus();
  void (async () => {
    if (looking || readPushPermission() !== "granted" || (await hasPushSubscription())) return;
    const reg = await registration();
    if (over || !reg) return;
    await reg.showNotification("Входящий видеозвонок", {
      body: "Откройте портал, чтобы ответить",
      tag,
      requireInteraction: true,
      lang: "ru",
      icon: "/icon-192.png",
      badge: "/badge-96.png?v=1",
      data: { u: window.location.pathname + window.location.search, n: null },
    });
  })().catch(() => {});
  return () => {
    over = true;
    void registration().then(async (reg) => {
      const list = (await reg?.getNotifications({ tag })) ?? [];
      for (const n of list) if (n.requireInteraction) n.close();
    });
  };
}
