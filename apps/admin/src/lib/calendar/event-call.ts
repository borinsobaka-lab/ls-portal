/**
 * Звонок события календаря в этой вкладке — окно конференции над порталом
 * (components/calendar/event-call-layer.tsx; переходы по разделам его не
 * закрывают). Комнату даёт сервер — lib/calendar/call.functions.ts.
 */
import { useSyncExternalStore } from "react";

export type EventCall = {
  eventId: string;
  title: string;
  link: string;
  minimized: boolean;
  /** Открыт в отдельной вкладке (iframe не грузим, чтобы не войти дважды). */
  external: boolean;
};

let current: EventCall | null = null;
const listeners = new Set<() => void>();

export function setEventCall(next: EventCall | null) {
  current = next;
  listeners.forEach((l) => l());
}

export function patchEventCall(patch: Partial<EventCall>) {
  if (current) setEventCall({ ...current, ...patch });
}

export function useEventCall(): EventCall | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
    () => null,
  );
}
