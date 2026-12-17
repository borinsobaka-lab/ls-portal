/**
 * Прячет нижнюю панель телефона (components/mobile-nav.tsx) — пока страница
 * сама во весь экран: открытый чат со своей шапкой «Назад» и полем ввода.
 * Отдельным модулем: его зовёт AdminShell, а панель тянет рейку и счётчики.
 */
import { useEffect, useSyncExternalStore } from "react";

let hiders = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** Пока компонент на экране и `hidden` — нижней панели нет. */
export function useHideBottomNav(hidden: boolean) {
  useEffect(() => {
    if (!hidden) return;
    hiders += 1;
    emit();
    return () => {
      hiders -= 1;
      emit();
    };
  }, [hidden]);
}

/** Спрятана ли нижняя панель страницей. */
export function useBottomNavHiddenByPage(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => hiders > 0,
    () => false,
  );
}

/*
 * Раздел, на который только что нажали в нижней панели: подсветка и полоса
 * «Раздел в разработке» меняются в само нажатие, а не когда роутер сменит
 * адрес (тогда полоса и подсветка менялись в разные кадры — панель
 * «мигала», замечание владельца 2026-12-17). Снимается, когда адрес сменился.
 */
let tapped: string | null = null;
const tapListeners = new Set<() => void>();

export function setTappedSection(key: string | null) {
  if (tapped === key) return;
  tapped = key;
  tapListeners.forEach((l) => l());
}

export function useTappedSection(): string | null {
  return useSyncExternalStore(
    (cb) => {
      tapListeners.add(cb);
      return () => tapListeners.delete(cb);
    },
    () => tapped,
    () => null,
  );
}
