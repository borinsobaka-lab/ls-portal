/**
 * Колонки досок показывают карточки частями (решение владельца 2026-12-18):
 * сначала `chunk`, следующие — когда низ колонки подходит к экрану; кончились
 * загруженные, а на сервере есть ещё (`hasMore`) — `onLoadMore`. Метку
 * (`sentinelRef`) ставят после карточек, пока `more`.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

export const BOARD_CHUNK = 30;

export function useChunkedList({
  total,
  hasMore,
  onLoadMore,
  paused,
  chunk = BOARD_CHUNK,
}: {
  total: number;
  hasMore?: boolean;
  onLoadMore?: () => void;
  paused?: boolean;
  chunk?: number;
}) {
  const [shown, setShown] = useState(chunk);
  const [el, setEl] = useState<HTMLElement | null>(null);
  const hidden = total > shown;
  const more = hidden || !!hasMore;
  const step = useRef(() => {});
  useLayoutEffect(() => {
    step.current = () => {
      if (total > shown) setShown((n) => n + chunk);
      else if (hasMore) onLoadMore?.();
    };
  });
  useEffect(() => {
    if (!el || !more || paused) return;
    // Новый наблюдатель после каждой порции: метка осталась на экране — сработает снова.
    const io = new IntersectionObserver(
      (es) => es.some((e) => e.isIntersecting) && step.current(),
      {
        rootMargin: "600px 0px",
      },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [el, more, paused, shown, total]);
  const sentinelRef = useCallback((node: HTMLElement | null) => setEl(node), []);
  return { limit: hidden ? shown : total, more, sentinelRef };
}
