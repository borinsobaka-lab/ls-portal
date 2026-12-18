/**
 * Перетаскивание карточек на досках портала (канбан проекта, «Мой план»,
 * «Сроки», «Доработки»): под курсором — наклонённая копия карточки с тенью,
 * на месте — бледный «след» (решение владельца 2026-12-17, как в его
 * таск-трекере). Доски тащат карточки HTML5 drag-and-drop: картинку под
 * курсором браузер снимает с элемента, переданного в setDragImage, —
 * поэтому кладём за край экрана обёртку с наклонённой копией, снимок берётся
 * сразу, обёртка убирается в следующем кадре. На сенсорном экране HTML5
 * drag-and-drop не работает (Android) или спорит с долгим нажатием (iPhone) —
 * там карточку тащит пальцем `lib/board-touch-drag.ts`.
 */
import type { DragEvent } from "react";

/** Угол наклона карточки в руке. */
export const BOARD_TILT_DEG = 4;
/**
 * Поля вокруг копии в снимке: браузер снимает картинку в границах обёртки,
 * всё, что за ними, обрезается. Наклон на 4° поднимает и опускает углы
 * карточки до ~10 px, тень уходит вниз ещё на ~21 px — при прежних 18 px
 * тень обрывалась ровной линией и казалась не наклонённой (замечание
 * владельца 2026-12-18).
 */
const PAD = 48;

export function startBoardDrag(e: DragEvent<HTMLElement>, el: HTMLElement = e.currentTarget) {
  const dt = e.dataTransfer;
  if (!dt) return;
  dt.effectAllowed = "move";
  if (typeof dt.setDragImage === "function" && typeof document !== "undefined") {
    const r = el.getBoundingClientRect();
    const wrap = document.createElement("div");
    wrap.setAttribute("aria-hidden", "true");
    wrap.style.cssText = `position:fixed;top:-10000px;left:-10000px;padding:${PAD}px;pointer-events:none;`;
    wrap.appendChild(tiltedCardCopy(el));
    document.body.appendChild(wrap);
    dt.setDragImage(wrap, e.clientX - r.left + PAD, e.clientY - r.top + PAD);
    requestAnimationFrame(() => wrap.remove());
  }
  // След на месте карточки — после снимка, иначе копия в руке тоже была бы бледной.
  requestAnimationFrame(() => el.setAttribute("data-board-dragging", ""));
}

/**
 * Наклонённая копия карточки с тенью — «в руке»: картинка перетаскивания мышью
 * и карточка под пальцем на телефоне (`lib/board-touch-drag.ts`).
 */
export function tiltedCardCopy(el: HTMLElement): HTMLElement {
  const r = el.getBoundingClientRect();
  const clone = el.cloneNode(true) as HTMLElement;
  clone.removeAttribute("id");
  clone.removeAttribute("data-board-dragging");
  clone.removeAttribute("data-board-before");
  clone.style.width = `${r.width}px`;
  clone.style.height = `${r.height}px`;
  clone.style.margin = "0";
  clone.style.opacity = "1";
  clone.style.contentVisibility = "visible";
  clone.style.transform = `rotate(${BOARD_TILT_DEG}deg)`;
  clone.style.boxShadow = "0 14px 30px -8px rgb(0 0 0 / 0.28), 0 4px 10px -4px rgb(0 0 0 / 0.12)";
  return clone;
}

export function endBoardDrag(e: DragEvent<HTMLElement>, el: HTMLElement = e.currentTarget) {
  el.removeAttribute("data-board-dragging");
}

/** Классы карточки: бледный след, пока её тащат. */
export const BOARD_DRAG_SOURCE_CLASS = "data-[board-dragging]:opacity-40";
