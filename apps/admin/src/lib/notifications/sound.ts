/**
 * Звук уведомлений портала (решение владельца 2026-12-17: «звук должен быть
 * всегда» — во вкладке, в другой вкладке, в другом разделе).
 *
 * - Звук браузер даёт странице только после нажатия на ней: ловим любое
 *   нажатие или клавишу на всех страницах портала (`installSoundUnlock`).
 *   Раньше это делал только слой видеозвонков — и только когда звонки
 *   настроены на сервере, поэтому сигнал молчал.
 * - Открыто несколько вкладок портала — звучит одна: вкладка в фокусе сразу,
 *   иначе «дежурная» (Web Locks: дежурной становится первая вкладка, где
 *   звук уже разрешён). Сыгравшая сообщает остальным (BroadcastChannel).
 * - Одно уведомление приходит дважды (событие Realtime и пуш) — звук один:
 *   журнал недавних ключей (`SoundLedger`).
 */
import { audioReady, onAudioReady, playNotifChime, unlockCallAudio } from "@/lib/chats/calls";
import { preloadSound } from "@/lib/sounds";
import { notifSoundEnabled } from "./live";
import { SoundLedger } from "./sound-logic";

export { soundKey, titleWithCount } from "./sound-logic";

// ---- Браузер ---------------------------------------------------------------

const ledger = new SoundLedger();
let channel: BroadcastChannel | null = null;
let onDuty = false;
let installed = false;

function looking() {
  return document.visibilityState === "visible" && document.hasFocus();
}

/** Ставится один раз в каркасе (PortalBackground). */
export function installSoundUnlock(): () => void {
  if (installed || typeof window === "undefined") return () => {};
  installed = true;
  preloadSound("notification");
  const unlock = () => {
    if (!audioReady()) unlockCallAudio();
  };
  const opts = { capture: true, passive: true } as const;
  window.addEventListener("pointerdown", unlock, opts);
  window.addEventListener("keydown", unlock, opts);
  window.addEventListener("touchend", unlock, opts);

  if ("BroadcastChannel" in window) {
    channel = new BroadcastChannel("portal-notif-sound");
    channel.onmessage = (e: MessageEvent<{ key?: string }>) => {
      if (typeof e.data?.key === "string") ledger.add(e.data.key);
    };
  }

  // Дежурная вкладка — первая, где звук разрешён; держит замок, пока открыта.
  let release: (() => void) | null = null;
  const stopWatch = onAudioReady(() => {
    if (release || onDuty) return;
    if (!("locks" in navigator)) {
      onDuty = true;
      return;
    }
    void navigator.locks.request(
      "portal-notif-sound",
      () =>
        new Promise<void>((resolve) => {
          onDuty = true;
          release = resolve;
        }),
    );
  });

  return () => {
    window.removeEventListener("pointerdown", unlock, opts);
    window.removeEventListener("keydown", unlock, opts);
    window.removeEventListener("touchend", unlock, opts);
    stopWatch();
    release?.();
    channel?.close();
    channel = null;
    onDuty = false;
    installed = false;
  };
}

/**
 * Прозвучать по уведомлению `key`. `true` — звук прозвучал (здесь или в
 * другой вкладке) либо выключен человеком в этом браузере; `false` — эта
 * вкладка звук не дала (пусть звучит системное уведомление).
 */
export async function chimeFor(key: string): Promise<boolean> {
  if (!notifSoundEnabled()) return true;
  if (ledger.has(key)) return true;
  if (!looking()) {
    if (!onDuty) return false;
    // Вкладка в фокусе (если есть) звучит первой.
    await new Promise((resolve) => setTimeout(resolve, 250));
    if (ledger.has(key)) return true;
  }
  ledger.add(key);
  const played = await playNotifChime();
  if (!played) {
    ledger.delete(key);
    return false;
  }
  channel?.postMessage({ key });
  return true;
}
