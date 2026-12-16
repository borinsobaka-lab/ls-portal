/**
 * Подсказка «включите уведомления» в каркасе портала
 * (components/notifications/push-prompt.tsx). Без неё пуши включали только
 * те, кто сам нашёл «Уведомления» → «Настройки»; на телефоне это почти никто.
 *
 * Шаги:
 * - `install-ios` — iPhone / iPad во вкладке Safari: пушей там нет вовсе,
 *   нужен портал с экрана «Домой» (iOS 16.4+) — показываем, как установить;
 * - `enable` — браузер умеет пуши, но этот браузер ещё не подписан
 *   (разрешение не спрашивали или подписка потерялась): кнопка «Включить» —
 *   окно разрешения только по нажатию (iOS иначе его не покажет);
 * - null — ничего не показываем: уже включены, запрещены (что делать —
 *   в настройках), не поддерживаются или человек нажал «Позже».
 *
 * «Позже» прячет подсказку на DISMISS_DAYS дней на этом устройстве.
 */
import type { PushPermission } from "./push-client";

export type PushPromptStep = "install-ios" | "enable" | null;

export const DISMISS_DAYS = 7;
export const DISMISS_STORAGE = "portal.pushPrompt.dismissedUntil";

export function pushPromptStep(s: {
  permission: PushPermission | null;
  /** Есть ли подписка этого браузера; null — ещё не знаем. */
  subscribed: boolean | null;
  ios: boolean;
  installed: boolean;
  /** Время, до которого «Позже» (мс), или null. */
  dismissedUntil: number | null;
  now: number;
}): PushPromptStep {
  if (s.dismissedUntil !== null && s.dismissedUntil > s.now) return null;
  if (s.permission === null || s.subscribed === null) return null;
  if (s.permission === "unsupported") return s.ios && !s.installed ? "install-ios" : null;
  if (s.permission === "denied") return null;
  if (s.permission === "granted" && s.subscribed) return null;
  return "enable";
}

export function dismissUntil(now: number): number {
  return now + DISMISS_DAYS * 24 * 60 * 60 * 1000;
}
