/**
 * Порядок строк списка перетаскиванием: мышью — нажать и повести, пальцем —
 * подержать `HOLD_MS` (строка «поднимается») и повести. Подержал и отпустил
 * на месте — остаётся меню строки (Radix открывает его само), сразу повёл —
 * обычная прокрутка. Расчёты — lib/press-sort.ts.
 *
 * Строка — элемент с `itemProps(id)`, все строки — внутри `listRef`.
 */
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";

import { moveItem, sortShift, sortTarget, type SortSpan } from "@/lib/press-sort";

const HOLD_MS = 280;
/** Сдвиг мыши, после которого это перенос, а не нажатие. */
const MOUSE_SLOP = 5;
/** Сдвиг пальца до подъёма, после которого это прокрутка. */
const TOUCH_SLOP = 8;

type Drag = { id: string; from: number; to: number; delta: number; spans: SortSpan[] };

export function usePressSort<E extends HTMLElement>(
  ids: string[],
  onReorder: (ids: string[]) => void,
) {
  const listRef = useRef<E | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const latest = useRef({ ids, onReorder });
  useEffect(() => {
    latest.current = { ids, onReorder };
  });
  const press = useRef<{ stop: () => void; lifted: boolean } | null>(null);
  const suppressClick = useRef(false);

  // Поднятую строку палец не должен прокручивать: слушатель обязан быть не
  // пассивным и стоять до касания, поэтому он на списке постоянно.
  const blockScroll = useCallback((e: TouchEvent) => {
    if (press.current?.lifted && e.cancelable) e.preventDefault();
  }, []);
  const setListRef = useCallback(
    (el: E | null) => {
      listRef.current?.removeEventListener("touchmove", blockScroll);
      listRef.current = el;
      el?.addEventListener("touchmove", blockScroll, { passive: false });
    },
    [blockScroll],
  );

  useEffect(() => () => press.current?.stop(), []);

  const start = (id: string, e: React.PointerEvent) => {
    if (e.button !== 0 || latest.current.ids.length < 2) return;
    press.current?.stop();
    suppressClick.current = false;
    const { pointerId } = e;
    const touch = e.pointerType !== "mouse";
    const y0 = e.clientY;
    const x0 = e.clientX;
    let current: Drag | null = null;

    const lift = () => {
      const list = latest.current.ids;
      const spans = list.map((key) => {
        const el = listRef.current?.querySelector(`[data-sort-id="${CSS.escape(key)}"]`);
        const r = el?.getBoundingClientRect();
        return { start: r?.top ?? 0, size: r?.height ?? 0 };
      });
      const from = list.indexOf(id);
      if (from < 0) return stop();
      state.lifted = true;
      current = { id, from, to: from, delta: 0, spans };
      setDrag(current);
      if (touch) navigator.vibrate?.(12);
    };
    const timer = touch ? window.setTimeout(lift, HOLD_MS) : undefined;

    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const dist = Math.hypot(ev.clientX - x0, ev.clientY - y0);
      if (!current) {
        if (touch) {
          if (dist > TOUCH_SLOP) stop();
          return;
        }
        if (dist < MOUSE_SLOP) return;
        lift();
      }
      if (!current) return;
      ev.preventDefault();
      const delta = ev.clientY - y0;
      if (dist > MOUSE_SLOP) suppressClick.current = true;
      current = { ...current, delta, to: sortTarget(current.spans, current.from, delta) };
      setDrag(current);
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const done = current;
      stop();
      if (done && done.to !== done.from) {
        latest.current.onReorder(moveItem(latest.current.ids, done.from, done.to));
      }
      // Нажатие, которое браузер пришлёт следом, — не переход по ссылке.
      window.setTimeout(() => (suppressClick.current = false), 0);
    };
    const cancel = (ev: PointerEvent) => {
      if (ev.pointerId === pointerId) stop();
    };
    const key = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") stop();
    };
    function stop() {
      window.clearTimeout(timer);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", key);
      press.current = null;
      setDrag(null);
    }
    const state = { stop, lifted: false };
    press.current = state;
    window.addEventListener("pointermove", move, { passive: false });
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key);
  };

  const itemProps = (id: string) => {
    const index = ids.indexOf(id);
    let style: CSSProperties | undefined;
    if (drag) {
      const own = drag.id === id;
      const shift = own ? drag.delta : sortShift(drag.spans, drag.from, drag.to, index);
      style = {
        transform: `translateY(${shift}px)`,
        transition: own ? "none" : "transform 150ms ease",
        ...(own ? { zIndex: 20, position: "relative" as const } : {}),
      };
    }
    return {
      "data-sort-id": id,
      style,
      onPointerDown: (e: React.PointerEvent) => start(id, e),
      onClickCapture: (e: React.MouseEvent) => {
        if (!suppressClick.current) return;
        e.preventDefault();
        e.stopPropagation();
      },
      // «Родное» перетаскивание ссылки спорит с нашим.
      onDragStart: (e: React.DragEvent) => e.preventDefault(),
    };
  };

  /** Открылось меню строки (подержали, не сдвинув) — переноса нет. */
  const cancel = () => press.current?.stop();

  return { listRef: setListRef, itemProps, cancel, draggingId: drag?.id ?? null };
}
