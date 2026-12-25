/**
 * Установка портала как приложения (PWA). Chrome и Edge присылают
 * `beforeinstallprompt` один раз при загрузке страницы — ловим его сразу при
 * загрузке модуля (его импортируют каркас и экран входа), а кнопка
 * «Установить» показывает окно установки позже: на компьютере — в настройках
 * уведомлений и в подсказке, на телефоне — в инструкции
 * (components/install/install-guide.tsx). Safari и iPhone этого события не
 * знают — там установка только по шагам.
 */
import { useSyncExternalStore } from "react";

type InstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" } | undefined>;
};

/**
 * Ход установки: окно браузера (prompting) → согласие → installing — браузер
 * ещё несколько секунд ставит приложение → installed.
 */
export type InstallPhase = "idle" | "prompting" | "installing" | "installed" | "failed";

/** Сколько показываем «устанавливается» после согласия — как в клиентском приложении. */
export const INSTALL_SECONDS = 10;

let deferred: InstallPromptEvent | null = null;
let phase: InstallPhase = "idle";
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function startInstalling() {
  if (phase === "installing" || phase === "installed") return;
  phase = "installing";
  emit();
  window.setTimeout(() => {
    phase = "installed";
    emit();
  }, INSTALL_SECONDS * 1000);
}

if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferred = e as InstallPromptEvent;
    emit();
  });
  window.addEventListener("appinstalled", () => {
    deferred = null;
    // Установили и из меню браузера, не кнопкой, — тоже показываем ход.
    startInstalling();
    emit();
  });
}

/** Можно показать окно установки (Chrome / Edge на компьютере и Android). */
export function useCanInstall(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => deferred !== null,
    () => false,
  );
}

export function useInstallPhase(): InstallPhase {
  return useSyncExternalStore(
    subscribe,
    () => phase,
    () => "idle",
  );
}

/** Окно установки; true — согласились. */
export async function promptInstall(): Promise<boolean> {
  const event = deferred;
  if (!event) return false;
  // Окно открывается одним событием один раз.
  deferred = null;
  phase = "prompting";
  emit();
  let outcome: "accepted" | "dismissed" | undefined;
  try {
    await event.prompt();
    outcome = (await event.userChoice)?.outcome;
  } catch {
    outcome = undefined;
  }
  if (outcome === "accepted") {
    phase = "idle";
    startInstalling();
    return true;
  }
  phase = outcome === "dismissed" ? "idle" : "failed";
  emit();
  return false;
}
