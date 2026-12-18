import { useEffect, type RefObject } from "react";

/**
 * Прокрутка доски «нажал и тянешь вбок» мышью (решение владельца 2026-12-18):
 * на Mac доску листают тачпадом, у мыши на Windows горизонтального колеса нет.
 * Срабатывает только с пустого места доски: нажатие на карточку (её переносит
 * перетаскивание), кнопку, ссылку, поле ввода или `[data-no-drag-scroll]` —
 * как раньше. Пальцем и пером листает сам браузер — их не трогаем. Пока
 * сдвиг меньше порога — это обычное нажатие; после прокрутки нажатие,
 * которым она закончилась, гасится.
 */
const SKIP =
  'a, button, input, textarea, select, label, [role="button"], [draggable="true"], [contenteditable="true"], [data-no-drag-scroll]';
const THRESHOLD = 5;

export function useDragScroll(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let start: { x: number; left: number; id: number } | null = null;
    let moved = false;

    const swallowClick = (e: MouseEvent) => {
      e.stopPropagation();
      e.preventDefault();
    };
    const onDown = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" || e.button !== 0) return;
      if (el.scrollWidth <= el.clientWidth) return;
      const target = e.target as Element | null;
      if (target?.closest(SKIP)) return;
      start = { x: e.clientX, left: el.scrollLeft, id: e.pointerId };
      moved = false;
    };
    const onMove = (e: PointerEvent) => {
      if (!start || e.pointerId !== start.id) return;
      const dx = e.clientX - start.x;
      if (!moved) {
        if (Math.abs(dx) < THRESHOLD) return;
        moved = true;
        el.setPointerCapture(e.pointerId);
        el.style.cursor = "grabbing";
        el.style.userSelect = "none";
        window.getSelection()?.removeAllRanges();
      }
      e.preventDefault();
      el.scrollLeft = start.left - dx;
    };
    const onUp = (e: PointerEvent) => {
      if (!start || e.pointerId !== start.id) return;
      start = null;
      if (!moved) return;
      moved = false;
      el.style.cursor = "";
      el.style.userSelect = "";
      if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
      // Нажатие, которым закончилась прокрутка, ничего не открывает.
      window.addEventListener("click", swallowClick, { capture: true, once: true });
      setTimeout(() => window.removeEventListener("click", swallowClick, { capture: true }), 0);
    };

    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("pointercancel", onUp);
    return () => {
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("pointercancel", onUp);
      window.removeEventListener("click", swallowClick, { capture: true });
    };
  }, [ref]);
}
