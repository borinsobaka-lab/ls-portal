import { useSyncExternalStore } from "react";

const MOBILE_BREAKPOINT = 768;
const QUERY = `(max-width: ${MOBILE_BREAKPOINT - 1}px)`;

function subscribe(onChange: () => void) {
  const mql = window.matchMedia(QUERY);
  mql.addEventListener("change", onChange);
  return () => mql.removeEventListener("change", onChange);
}

/**
 * Телефон (уже md). Значение известно с первой отрисовки в браузере (на
 * сервере и при гидратации — false): раньше первый кадр всегда был «не
 * телефон», и каркас на телефоне сначала строил боковое меню для широкого
 * экрана, а следом выбрасывал его и строил шторку.
 */
export function useIsMobile() {
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(QUERY).matches,
    () => false,
  );
}
