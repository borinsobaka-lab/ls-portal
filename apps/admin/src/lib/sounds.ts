/**
 * Звуки портала (решение владельца 2026-12-17). Файлы — `public/sounds/`.
 *
 * Играет Web Audio: звук начинается сразу, не перебивает музыку человека и
 * не держит медиасессию телефона. Файл скачивается заранее (`preloadSound`,
 * например при открытии окна подтверждения), расшифровывается при первом
 * проигрывании. Контекст заводится в нажатии — браузер так разрешает звук.
 */

export type PortalSound = "delete" | "notification";

const FILES: Record<PortalSound, string> = {
  delete: "/sounds/delete.mp3",
  notification: "/sounds/notification.mp3",
};

/** Громкость каждого звука: звук действия тише уведомления. */
const VOLUME: Record<PortalSound, number> = {
  delete: 0.45,
  notification: 0.6,
};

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
  void fetchSound(name);
}

/**
 * Проиграть звук. Звук действия — вызывать в обработчике нажатия. Ошибки —
 * молча; `true` — звук пошёл.
 */
export async function playSound(name: PortalSound): Promise<boolean> {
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
