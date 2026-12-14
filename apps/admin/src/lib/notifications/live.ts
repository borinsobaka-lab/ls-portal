/**
 * Живые уведомления открытого портала: событие Realtime `notif` из личной
 * темы `user:<id>` (notif_broadcast в базе, подписка — lib/chats/realtime.ts)
 * и настройка звука этого браузера.
 */
import { useSyncExternalStore } from "react";

import type { NotifLiveEvent } from "./present";

const listeners = new Set<(e: NotifLiveEvent) => void>();

export function emitNotifEvent(e: NotifLiveEvent) {
  if (!e || typeof e.kind !== "string" || typeof e.title !== "string") return;
  listeners.forEach((l) => l(e));
}

export function onNotifEvent(l: (e: NotifLiveEvent) => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

// ---- Звук — настройка этого браузера ------------------------------------------

const SOUND_STORAGE = "portal.notifSound";
const soundListeners = new Set<() => void>();

export function notifSoundEnabled(): boolean {
  try {
    return window.localStorage.getItem(SOUND_STORAGE) !== "off";
  } catch {
    return true;
  }
}

export function setNotifSound(on: boolean) {
  try {
    if (on) window.localStorage.removeItem(SOUND_STORAGE);
    else window.localStorage.setItem(SOUND_STORAGE, "off");
  } catch {
    // приватный режим — настройка не запомнится
  }
  soundListeners.forEach((l) => l());
}

export function useNotifSound(): boolean {
  return useSyncExternalStore(
    (l) => {
      soundListeners.add(l);
      return () => soundListeners.delete(l);
    },
    notifSoundEnabled,
    () => true,
  );
}
