import { useEffect, type RefObject } from "react";

/**
 * Прокрутка доски «нажал и тянешь вбок» мышью (решение владельца 2026-12-18):
 * на Mac доску листают тачпадом, у мыши на Windows горизонтального колеса нет.
 * Срабатывает только с пустого места доски: нажатие на карточку (её переносит
 * перетаскивание), кнопку, ссылку, поле ввода или `[data-no-drag-scroll]` —
 * как раньше. Пальцем и пером листает сам браузер — их не трогаем. Пока
 * сдвиг меньше порога — это обычное нажатие; после прокрутки нажатие,
 * которым она закончилась, гасится.
 * Тянуть можно за всю рабочую область страницы от верха доски до низа экрана
 * (решение владельца 2026-12-25), а не только за сами колонки: слушает
 * `.admin-main`. Досок несколько (дорожки по исполнителям) — едет та, на
 * уровне которой нажали (заголовок дорожки — её доска), ниже всех — последняя.
 */
const SKIP =
  'a, button, input, textarea, select, label, [role="button"], [draggable="true"], [contenteditable="true"], [data-no-drag-scroll]';
const THRESHOLD = 5;
const BOARD_ATTR = "data-drag-scroll-board";

/** Нажали на полосу прокрутки элемента, а не на его содержимое. */
function onScrollbar(el: Element, e: PointerEvent) {
  const r = el.getBoundingClientRect();
  return e.clientX >= r.left + el.clientWidth || e.clientY >= r.top + el.clientHeight;
}

/** Доска, которую двигает нажатие на высоте y; выше первой доски — никакая. */
function boardAt(area: HTMLElement, y: number): Element | null {
  const boards = [...area.querySelectorAll(`[${BOARD_ATTR}]`)];
  if (!boards.length || y < boards[0].getBoundingClientRect().top) return null;
  return boards.find((b) => y < b.getBoundingClientRect().bottom) ?? boards[boards.length - 1];
}

export function useDragScroll(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const area = el.closest<HTMLElement>(".admin-main") ?? el;
    el.setAttribute(BOARD_ATTR, "");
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
      if ((target === area || target === el) && onScrollbar(target, e)) return;
      if (!el.contains(target) && boardAt(area, e.clientY) !== el) return;
      start = { x: e.clientX, left: el.scrollLeft, id: e.pointerId };
      moved = false;
    };
    const onMove = (e: PointerEvent) => {
      if (!start || e.pointerId !== start.id) return;
      const dx = e.clientX - start.x;
      if (!moved) {
        if (Math.abs(dx) < THRESHOLD) return;
        moved = true;
        area.setPointerCapture(e.pointerId);
        area.style.cursor = "grabbing";
        area.style.userSelect = "none";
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
      area.style.cursor = "";
      area.style.userSelect = "";
      if (area.hasPointerCapture(e.pointerId)) area.releasePointerCapture(e.pointerId);
      // Нажатие, которым закончилась прокрутка, ничего не открывает.
      window.addEventListener("click", swallowClick, { capture: true, once: true });
      setTimeout(() => window.removeEventListener("click", swallowClick, { capture: true }), 0);
    };

    area.addEventListener("pointerdown", onDown);
    area.addEventListener("pointermove", onMove);
    area.addEventListener("pointerup", onUp);
    area.addEventListener("pointercancel", onUp);
    return () => {
      area.removeEventListener("pointerdown", onDown);
      area.removeEventListener("pointermove", onMove);
      area.removeEventListener("pointerup", onUp);
      area.removeEventListener("pointercancel", onUp);
      window.removeEventListener("click", swallowClick, { capture: true });
    };
  }, [ref]);
}
