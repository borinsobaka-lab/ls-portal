/**
 * Место прокрутки статьи при смене показа: лёгкий показ ↔ редактор
 * (components/kb/kb-content.tsx). Разметка текста при этом строится заново,
 * и рабочая область без этого прыгала бы к началу или на высоту плашки
 * «Редактирование». Запоминаем верхний видимый блок (его id и где он стоял)
 * перед тем, как прежний показ уйдёт, и ставим тот же блок на то же место в
 * новом.
 */

type Anchor = {
  /** id верхнего видимого блока; null — блоков не видно. */
  blockId: string | null;
  /** Где стоял его верх относительно верха прокручиваемой области, px. */
  offset: number;
  scrollTop: number;
  at: number;
};

/** Сколько живёт запомненное место: смена показа — один кадр, не переход по страницам. */
const FRESH_MS = 1000;
const anchors = new Map<string, Anchor>();
const restoredAt = new Map<string, number>();

/** Ближайший предок с прокруткой (рабочая область портала, тело окна). */
function scroller(el: Element): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const overflow = getComputedStyle(p).overflowY;
    if ((overflow === "auto" || overflow === "scroll") && p.scrollHeight > p.clientHeight) return p;
  }
  return null;
}

/** Запомнить место — когда показ `root` документа `key` уходит со страницы. */
export function captureKbScroll(key: string, root: Element): void {
  const box = scroller(root);
  if (!box) return;
  const top = box.getBoundingClientRect().top;
  let blockId: string | null = null;
  let offset = 0;
  for (const el of root.querySelectorAll<HTMLElement>('[data-node-type="blockOuter"][data-id]')) {
    const rect = el.getBoundingClientRect();
    if (rect.height > 0 && rect.bottom > top + 1) {
      blockId = el.getAttribute("data-id");
      offset = rect.top - top;
      break;
    }
  }
  anchors.set(key, { blockId, offset, scrollTop: box.scrollTop, at: Date.now() });
}

/** Вернуть место в новом показе `root`; true — было что возвращать. */
export function restoreKbScroll(key: string, root: Element): boolean {
  const anchor = anchors.get(key);
  if (!anchor || Date.now() - anchor.at > FRESH_MS) {
    anchors.delete(key);
    return false;
  }
  restoredAt.set(key, Date.now());
  const box = scroller(root);
  if (!box) return true;
  const el = anchor.blockId
    ? root.querySelector<HTMLElement>(
        `[data-node-type="blockOuter"][data-id="${CSS.escape(anchor.blockId)}"]`,
      )
    : null;
  if (el && el.getClientRects().length > 0) {
    // Статью не листали — её начало остаётся на месте.
    if (anchor.scrollTop <= 0) return true;
    const now = el.getBoundingClientRect().top - box.getBoundingClientRect().top;
    box.scrollTop += now - anchor.offset;
  } else if (box.scrollTop !== anchor.scrollTop) {
    box.scrollTop = anchor.scrollTop;
  }
  return true;
}

/** Место только что вернули — переход к `#id` из адреса повторять не нужно. */
export function kbScrollJustRestored(key: string): boolean {
  return Date.now() - (restoredAt.get(key) ?? 0) < FRESH_MS;
}
