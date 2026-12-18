/**
 * Перетаскивание карточек досок пальцем (канбан проекта, «Мой план»,
 * «Доработки»). HTML5 drag-and-drop на телефоне не работает (Android) или
 * спорит с долгим нажатием и выделением текста (iPhone), поэтому на
 * сенсорном экране карточку тащит этот модуль:
 *
 * - коснулся и сразу повёл — обычная прокрутка доски, карточку не трогаем;
 * - быстро коснулся — нажатие (открыть задачу);
 * - подержал `HOLD_MS` — карточка «поднимается» (лёгкая вибрация, след на
 *   месте, наклонённая копия под пальцем); повёл — тащим, колонка под
 *   пальцем подсвечивается, у края экрана доска сама прокручивается вбок,
 *   у верха и низа — вверх и вниз; отпустил над колонкой — `onDrop`;
 * - подержал и отпустил, не сдвинув, — `onHoldRelease` (меню «Переместить в
 *   этап», им же можно перенести без перетаскивания).
 *
 * Колонка — элемент с `data-board-drop="<ключ>"` (`data-board-ordered` — в
 * ней важен порядок: линия «встанет сюда» у карточки), карточка —
 * `data-board-card="<ключ>"`. Подсветку ставит сам модуль атрибутами
 * `data-board-over` (колонка) и `data-board-before` (карточка), без
 * перерисовки React.
 */
import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";

import { tiltedCardCopy } from "@/lib/board-drag";

/** Сколько держать палец, чтобы поднять карточку. */
export const HOLD_MS = 350;
/** Сдвиг до подъёма, после которого это прокрутка, а не перетаскивание. */
export const SCROLL_SLOP_PX = 8;
/** Сдвиг поднятой карточки, после которого отпускание — перенос, а не меню. */
export const MOVE_SLOP_PX = 6;
/** Полоса у края, где доска прокручивается сама. */
export const EDGE_PX = 56;
/** Наибольшая скорость прокрутки у самого края, px за кадр. */
export const EDGE_SPEED = 18;

/**
 * Скорость прокрутки у края: 0 — палец не у края, отрицательная — к началу.
 * `start`/`end` — видимые границы области прокрутки, `zoneEnd` — полоса у
 * конца (снизу её больше: там нижняя панель телефона).
 */
export function edgeSpeed(
  pos: number,
  start: number,
  end: number,
  zoneStart = EDGE_PX,
  zoneEnd = EDGE_PX,
): number {
  if (end - start < zoneStart + zoneEnd) return 0;
  if (pos < start + zoneStart) {
    const k = Math.min(1, (start + zoneStart - pos) / zoneStart);
    return -Math.ceil(k * EDGE_SPEED);
  }
  if (pos > end - zoneEnd) {
    const k = Math.min(1, (pos - (end - zoneEnd)) / zoneEnd);
    return Math.ceil(k * EDGE_SPEED);
  }
  return 0;
}

export function distance(ax: number, ay: number, bx: number, by: number): number {
  return Math.hypot(ax - bx, ay - by);
}

// ---- Сенсорный ли экран ------------------------------------------------------------

const COARSE = "(pointer: coarse)";

function subscribeCoarse(onChange: () => void) {
  const mql = window.matchMedia(COARSE);
  mql.addEventListener("change", onChange);
  return () => mql.removeEventListener("change", onChange);
}

/**
 * Основной указатель — палец. Тогда HTML5 `draggable` у карточек выключаем:
 * на iPhone он поднимал «родное» перетаскивание поверх нашего.
 */
export function useCoarsePointer(): boolean {
  return useSyncExternalStore(
    subscribeCoarse,
    () => window.matchMedia(COARSE).matches,
    () => false,
  );
}

// ---- Хук ---------------------------------------------------------------------------

export type BoardTouchDragOptions = {
  /** Можно ли тащить эту карточку (завершённую — нельзя, меню — можно). */
  enabled: boolean;
  /** Отпустили над колонкой: её ключ и карточка, перед которой встать (null — в конец). */
  onDrop?: (dropKey: string, beforeKey: string | null) => void;
  /** Подержали и отпустили, не сдвинув (точка — где палец). */
  onHoldRelease?: (x: number, y: number) => void;
};

type Active = {
  ghost: HTMLElement;
  /** Где была карточка и где палец её взял. */
  left: number;
  top: number;
  x0: number;
  y0: number;
  x: number;
  y: number;
  moved: boolean;
  col: HTMLElement | null;
  before: HTMLElement | null;
  /** Ключ карточки, перед которой встать; null — в конец колонки. */
  beforeKey: string | null;
  scrollX: HTMLElement | null;
  scrollY: HTMLElement | null;
  raf: number;
};

function scrollableAncestor(el: HTMLElement, axis: "x" | "y"): HTMLElement | null {
  for (let n = el.parentElement; n; n = n.parentElement) {
    const style = getComputedStyle(n);
    const overflow = axis === "x" ? style.overflowX : style.overflowY;
    if (overflow !== "auto" && overflow !== "scroll") continue;
    if (axis === "x" ? n.scrollWidth > n.clientWidth : n.scrollHeight > n.clientHeight) return n;
  }
  if (axis === "y") {
    const doc = document.scrollingElement as HTMLElement | null;
    if (doc && doc.scrollHeight > doc.clientHeight) return doc;
  }
  return null;
}

/** Нижняя панель телефона закрывает низ экрана — прокрутка начинается выше неё. */
function bottomInset(): number {
  const v = getComputedStyle(document.documentElement).getPropertyValue("--mobile-tabbar-h");
  const px = parseFloat(v);
  return Number.isFinite(px) ? px : 0;
}

/**
 * Перетаскивание карточки пальцем. Возвращает `ref` для карточки и
 * `touchBusy()` — идёт ли сейчас касание этой карточки (тогда «родное» меню
 * долгого нажатия Android и таймер Radix не нужны), `consumeClick()` — нажатие
 * после подъёма карточки не открывает её.
 */
export function useBoardTouchDrag<T extends HTMLElement>(opts: BoardTouchDragOptions) {
  const optsRef = useRef(opts);
  useEffect(() => {
    optsRef.current = opts;
  });
  const stateRef = useRef<{
    el: T | null;
    pending: { x: number; y: number; timer: number } | null;
    active: Active | null;
    suppressClickUntil: number;
    detach: (() => void) | null;
  }>({ el: null, pending: null, active: null, suppressClickUntil: 0, detach: null });

  const ref = useCallback((el: T | null) => {
    const st = stateRef.current;
    if (st.el === el) return;
    st.detach?.();
    st.detach = null;
    st.el = el;
    if (!el) return;

    const clearMarks = (a: Active) => {
      a.col?.removeAttribute("data-board-over");
      a.before?.removeAttribute("data-board-before");
    };

    const finish = () => {
      const p = st.pending;
      if (p) window.clearTimeout(p.timer);
      st.pending = null;
      const a = st.active;
      st.active = null;
      if (!a) return;
      cancelAnimationFrame(a.raf);
      clearMarks(a);
      a.ghost.remove();
      el.removeAttribute("data-board-dragging");
      st.suppressClickUntil = Date.now() + 700;
    };

    const hitTest = (a: Active) => {
      const under = document.elementFromPoint(a.x, a.y) as HTMLElement | null;
      let col = under?.closest<HTMLElement>("[data-board-drop]") ?? null;
      let before: HTMLElement | null = null;
      let beforeKey: string | null = null;
      if (col) {
        const card = under?.closest<HTMLElement>("[data-board-card]") ?? null;
        if (card === el) {
          // Над своим же местом — переноса нет.
          col = null;
        } else if (col.hasAttribute("data-board-ordered") && card && col.contains(card)) {
          // Верхняя половина карточки — встать перед ней, нижняя — после неё.
          const r = card.getBoundingClientRect();
          let target: HTMLElement | null = card;
          if (a.y > r.top + r.height / 2) {
            const cards = [...col.querySelectorAll<HTMLElement>("[data-board-card]")];
            target = cards[cards.indexOf(card) + 1] ?? null;
            if (target === el) target = cards[cards.indexOf(card) + 2] ?? null;
          }
          before = target;
          beforeKey = target?.getAttribute("data-board-card") ?? null;
        }
      }
      if (col !== a.col) {
        a.col?.removeAttribute("data-board-over");
        col?.setAttribute("data-board-over", "");
        a.col = col;
      }
      if (before !== a.before) {
        a.before?.removeAttribute("data-board-before");
        before?.setAttribute("data-board-before", "");
        a.before = before;
      }
      a.beforeKey = beforeKey;
    };

    const tick = () => {
      const a = st.active;
      if (!a) return;
      let scrolled = false;
      if (a.moved && a.scrollX) {
        const r = a.scrollX.getBoundingClientRect();
        const v = edgeSpeed(a.x, Math.max(r.left, 0), Math.min(r.right, window.innerWidth));
        if (v) {
          const before = a.scrollX.scrollLeft;
          a.scrollX.scrollLeft += v;
          scrolled ||= a.scrollX.scrollLeft !== before;
        }
      }
      if (a.moved && a.scrollY) {
        const doc = a.scrollY === document.scrollingElement;
        const r = doc ? { top: 0, bottom: window.innerHeight } : a.scrollY.getBoundingClientRect();
        const v = edgeSpeed(
          a.y,
          Math.max(r.top, 0),
          Math.min(r.bottom, window.innerHeight),
          EDGE_PX,
          EDGE_PX + bottomInset(),
        );
        if (v) {
          const before = a.scrollY.scrollTop;
          a.scrollY.scrollTop += v;
          scrolled ||= a.scrollY.scrollTop !== before;
        }
      }
      if (scrolled) hitTest(a);
      a.raf = requestAnimationFrame(tick);
    };

    const lift = () => {
      const p = st.pending;
      st.pending = null;
      if (!p || !el.isConnected) return;
      const r = el.getBoundingClientRect();
      const ghost = document.createElement("div");
      ghost.setAttribute("aria-hidden", "true");
      ghost.setAttribute("data-board-ghost", "");
      ghost.style.cssText = `position:fixed;left:${r.left}px;top:${r.top}px;z-index:100;pointer-events:none;transition:transform 120ms ease-out;transform:scale(1.03);`;
      ghost.appendChild(tiltedCardCopy(el));
      document.body.appendChild(ghost);
      el.setAttribute("data-board-dragging", "");
      navigator.vibrate?.(12);
      st.active = {
        ghost,
        left: r.left,
        top: r.top,
        x0: p.x,
        y0: p.y,
        x: p.x,
        y: p.y,
        moved: false,
        col: null,
        before: null,
        beforeKey: null,
        scrollX: scrollableAncestor(el, "x"),
        scrollY: scrollableAncestor(el, "y"),
        raf: 0,
      };
      st.active.raf = requestAnimationFrame(tick);
    };

    const onStart = (e: TouchEvent) => {
      const o = optsRef.current;
      if (e.touches.length !== 1 || (!o.enabled && !o.onHoldRelease)) {
        finish();
        return;
      }
      const t = e.touches[0];
      if (st.pending) window.clearTimeout(st.pending.timer);
      st.pending = { x: t.clientX, y: t.clientY, timer: window.setTimeout(lift, HOLD_MS) };
    };

    const onMove = (e: TouchEvent) => {
      const t = e.touches[0];
      if (!t) return;
      const p = st.pending;
      if (p) {
        if (distance(t.clientX, t.clientY, p.x, p.y) > SCROLL_SLOP_PX) {
          // Повёл сразу — это прокрутка доски.
          window.clearTimeout(p.timer);
          st.pending = null;
        }
        return;
      }
      const a = st.active;
      if (!a) return;
      if (!e.cancelable) {
        // Браузер уже прокручивает — тащить не выйдет.
        finish();
        return;
      }
      e.preventDefault();
      a.x = t.clientX;
      a.y = t.clientY;
      if (!a.moved && distance(a.x, a.y, a.x0, a.y0) > MOVE_SLOP_PX) {
        if (!optsRef.current.enabled) {
          // Эту карточку не переносят (завершённая) — повёл, значит передумал.
          finish();
          return;
        }
        a.moved = true;
      }
      if (!a.moved) return;
      a.ghost.style.transition = "none";
      a.ghost.style.transform = `translate(${a.x - a.x0}px, ${a.y - a.y0}px)`;
      hitTest(a);
    };

    const onEnd = () => {
      const a = st.active;
      if (!a) {
        finish();
        return;
      }
      const o = optsRef.current;
      const { moved, x, y } = a;
      const key = a.col?.getAttribute("data-board-drop") ?? null;
      const beforeKey = a.beforeKey;
      finish();
      if (moved) {
        if (key) o.onDrop?.(key, beforeKey);
      } else {
        o.onHoldRelease?.(x, y);
      }
    };

    el.addEventListener("touchstart", onStart, { passive: true });
    // Не пассивный: поднятую карточку тащим, а не прокручиваем страницу.
    el.addEventListener("touchmove", onMove, { passive: false });
    el.addEventListener("touchend", onEnd);
    el.addEventListener("touchcancel", finish);
    st.detach = () => {
      finish();
      el.removeEventListener("touchstart", onStart);
      el.removeEventListener("touchmove", onMove);
      el.removeEventListener("touchend", onEnd);
      el.removeEventListener("touchcancel", finish);
    };
  }, []);

  useEffect(() => () => stateRef.current.detach?.(), []);

  const touchBusy = useCallback(() => {
    const st = stateRef.current;
    return st.pending !== null || st.active !== null;
  }, []);
  const consumeClick = useCallback(() => {
    const st = stateRef.current;
    if (Date.now() < st.suppressClickUntil) {
      st.suppressClickUntil = 0;
      return true;
    }
    return false;
  }, []);
  return { ref, touchBusy, consumeClick };
}

/** Классы колонки и карточки: подсветка, пока над ними держат карточку пальцем. */
export const BOARD_TOUCH_OVER_CLASS =
  "data-[board-over]:border-chat-accent data-[board-over]:bg-chat-accent-soft";
export const BOARD_TOUCH_BEFORE_CLASS =
  "data-[board-before]:before:absolute data-[board-before]:before:inset-x-0 data-[board-before]:before:-top-1.5 data-[board-before]:before:h-0.5 data-[board-before]:before:rounded data-[board-before]:before:bg-chat-accent";
