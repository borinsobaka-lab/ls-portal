/**
 * Логика звука уведомлений без браузера (lib/notifications/sound.ts): один
 * звук на уведомление, ключ звука, число новых в названии вкладки.
 */

/** Одно уведомление из двух источников и пачка сообщений одного чата — один звук. */
export const SAME_SOUND_MS = 6_000;

export class SoundLedger {
  private seen = new Map<string, number>();
  constructor(private windowMs = SAME_SOUND_MS) {}

  has(key: string, now = Date.now()): boolean {
    for (const [k, at] of this.seen) if (now - at > this.windowMs) this.seen.delete(k);
    return this.seen.has(key);
  }

  add(key: string, now = Date.now()) {
    this.seen.set(key, now);
  }

  delete(key: string) {
    this.seen.delete(key);
  }
}

/** Ключ звука уведомления: строка ленты, иначе адрес, иначе вид. */
export function soundKey(id: string | null | undefined, path: string | null, kind: string) {
  return id ? `n:${id}` : `p:${path ?? kind}`;
}

/** Число новых в названии вкладки: «(3) Чаты · LadyFitPro». */
export function titleWithCount(title: string, count: number): string {
  const base = title.replace(/^\(\d+\+?\)\s+/, "");
  if (count <= 0) return base;
  return `(${count > 99 ? "99+" : count}) ${base}`;
}
