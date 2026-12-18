import { useSyncExternalStore } from "react";

/**
 * Задача окном поверх любой страницы (решение владельца 2026-12-18: задачи
 * открываются везде одинаково — как в «Задачах», окном, а не отдельной
 * страницей). Окно рисует `TaskWindowHost` в каркасе портала; открыть —
 * `openTaskWindow`, ссылку уведомления `/tasks/1234?comment=…` разбирает
 * `taskLinkOf`.
 */
export type TaskWindow = { number: number; comment?: string };

let current: TaskWindow | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const l of listeners) l();
}

export function openTaskWindow(w: TaskWindow) {
  current = w;
  emit();
}

export function closeTaskWindow() {
  current = null;
  emit();
}

export function useTaskWindow(): TaskWindow | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
    () => null,
  );
}

/** `/tasks/1234` или `/tasks/1234?comment=<id>` → номер и комментарий. */
export function taskLinkOf(url: string | null | undefined): TaskWindow | null {
  if (!url) return null;
  const m = /^\/tasks\/(\d+)\/?(?:\?([^#]*))?(?:#.*)?$/.exec(url);
  if (!m) return null;
  const number = Number(m[1]);
  if (!Number.isSafeInteger(number) || number <= 0) return null;
  const comment = new URLSearchParams(m[2] ?? "").get("comment") || undefined;
  return comment ? { number, comment } : { number };
}

/** Ссылка на задачу — окном; `true`, если открыли. */
export function openTaskLink(url: string | null | undefined): boolean {
  const w = taskLinkOf(url);
  if (!w) return false;
  openTaskWindow(w);
  return true;
}
