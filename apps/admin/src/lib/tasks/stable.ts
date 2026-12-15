/**
 * Обработчик с постоянной ссылкой: строки и карточки задач в React.memo не
 * перерисовываются оттого, что родитель создал функцию заново, а вызов всегда
 * попадает в её последнюю версию. Только для обработчиков событий — во время
 * отрисовки не вызывать. Здесь же — подсветка колонки доски при перетаскивании.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

export function useStableCallback<A extends unknown[], R>(
  fn: (...args: A) => R,
): (...args: A) => R {
  const ref = useRef(fn);
  useLayoutEffect(() => {
    ref.current = fn;
  });
  return useCallback((...args: A) => ref.current(...args), []);
}

/** Сейчас — с точностью до минуты: расчёты «по сроку» не пересчитываются на каждую отрисовку. */
export function minuteNow(): number {
  return Math.floor(Date.now() / 60_000) * 60_000;
}

/** Над колонкой карточка — подсветка. Состояние своё: соседние колонки не перерисовываются. */
export function useDropHighlight() {
  const [over, setOver] = useState(false);
  useEffect(() => {
    if (!over) return;
    // Перетаскивание кончилось где угодно (и отменой) — подсветку снять.
    const off = () => setOver(false);
    window.addEventListener("dragend", off);
    window.addEventListener("drop", off);
    return () => {
      window.removeEventListener("dragend", off);
      window.removeEventListener("drop", off);
    };
  }, [over]);
  return [over, setOver] as const;
}
