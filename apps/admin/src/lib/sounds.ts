/**
 * Звуки портала (решение владельца 2026-12-17). Файлы — `public/sounds/`.
 *
 * Играет Web Audio: звук начинается сразу, не перебивает музыку человека и
 * не держит медиасессию телефона. Файл скачивается заранее (`preloadSound`,
 * например при открытии окна подтверждения), расшифровывается при первом
 * проигрывании. Контекст заводится в нажатии — браузер так разрешает звук.
 */
import { useSyncExternalStore } from "react";

export type PortalSound = "delete" | "notification" | "send" | "success" | "tick";

const FILES: Record<PortalSound, string> = {
  delete: "/sounds/delete.mp3",
  notification: "/sounds/notification.mp3",
  send: "/sounds/send.mp3",
  success: "/sounds/success.mp3",
  tick: "/sounds/tick.mp3",
};

/** Громкость каждого звука: звук действия тише уведомления. */
const VOLUME: Record<PortalSound, number> = {
  delete: 0.45,
  notification: 0.6,
  send: 0.35,
  success: 0.5,
  tick: 0.4,
};

/**
 * Звуки действий человека (всё, кроме уведомления) выключаются отдельно —
 * «Звуки действий» в настройках уведомлений; настройка этого браузера.
 * Звук уведомлений — свой выключатель (`notifSoundEnabled`).
 */
const ACTION_SOUNDS_STORAGE = "portal.actionSounds";
const actionListeners = new Set<() => void>();

export function actionSoundsEnabled(): boolean {
  try {
    return window.localStorage.getItem(ACTION_SOUNDS_STORAGE) !== "off";
  } catch {
    return true;
  }
}

export function setActionSounds(on: boolean) {
  try {
    if (on) window.localStorage.removeItem(ACTION_SOUNDS_STORAGE);
    else window.localStorage.setItem(ACTION_SOUNDS_STORAGE, "off");
  } catch {
    // приватный режим — настройка не запомнится
  }
  actionListeners.forEach((l) => l());
}

export function useActionSounds(): boolean {
  return useSyncExternalStore(
    (l) => {
      actionListeners.add(l);
      return () => actionListeners.delete(l);
    },
    actionSoundsEnabled,
    () => true,
  );
}

let ctx: AudioContext | null = null;
const raw = new Map<PortalSound, Promise<ArrayBuffer | null>>();
const decoded = new Map<PortalSound, Promise<AudioBuffer | null>>();

/**
 * Общий звуковой контекст портала (звонки, уведомления, звуки действий):
 * разрешённый нажатием, он годится всем.
 */
export function portalAudio(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  ctx ??= new Ctor();
  return ctx;
}

/** Состояние контекста, не заводя его. */
export function portalAudioState(): AudioContextState | null {
  return ctx?.state ?? null;
}

function fetchSound(name: PortalSound): Promise<ArrayBuffer | null> {
  let p = raw.get(name);
  if (!p) {
    p = fetch(FILES[name])
      .then((r) => (r.ok ? r.arrayBuffer() : null))
      .catch(() => null);
    raw.set(name, p);
    // Не скачалось — попробовать снова в следующий раз.
    void p.then((b) => {
      if (!b) raw.delete(name);
    });
  }
  return p;
}

/** Скачать звук заранее, чтобы он прозвучал без задержки. */
export function preloadSound(name: PortalSound) {
  if (typeof window === "undefined") return;
  if (name !== "notification" && !actionSoundsEnabled()) return;
  void fetchSound(name);
}

/**
 * Проиграть звук. Звук действия — вызывать в обработчике нажатия. Ошибки —
 * молча; `true` — звук пошёл.
 */
export async function playSound(name: PortalSound): Promise<boolean> {
  if (name !== "notification" && !actionSoundsEnabled()) return false;
  const ac = portalAudio();
  if (!ac) return false;
  if (ac.state === "suspended") void ac.resume().catch(() => {});
  let buf = decoded.get(name);
  if (!buf) {
    buf = fetchSound(name).then((data) =>
      // decodeAudioData портит переданный буфер — отдать копию.
      data ? ac.decodeAudioData(data.slice(0)).catch(() => null) : null,
    );
    decoded.set(name, buf);
    void buf.then((b) => {
      if (!b) decoded.delete(name);
    });
  }
  const b = await buf;
  if (!b) return false;
  const src = ac.createBufferSource();
  const gain = ac.createGain();
  gain.gain.value = VOLUME[name];
  src.buffer = b;
  src.connect(gain).connect(ac.destination);
  src.start();
  return true;
}

/**
 * Звук подтверждения в `useConfirm`: удаление — по надписи кнопки
 * («Удалить…», «В корзину», «Убрать», «Очистить»), если звук не задан явно.
 */
export function confirmSound(label: string, explicit?: PortalSound | null): PortalSound | null {
  if (explicit !== undefined) return explicit;
  return /^(удалить|в корзину|убрать|очистить)/i.test(label.trim()) ? "delete" : null;
}

/**
 * Звук ошибки: каждый `toast.error` портала звучит «tick» — не чаще раза в
 * секунду (пачка ошибок — один звук). Ставится один раз в каркасе.
 */
let errorSoundInstalled = false;
export function installErrorSound(toast: { error: (...args: never[]) => unknown }) {
  if (errorSoundInstalled || typeof window === "undefined") return;
  errorSoundInstalled = true;
  const original = toast.error.bind(toast) as (...args: unknown[]) => unknown;
  let last = 0;
  (toast as { error: (...args: unknown[]) => unknown }).error = (...args: unknown[]) => {
    const now = Date.now();
    if (now - last > 1000) {
      last = now;
      void playSound("tick");
    }
    return original(...args);
  };
}
